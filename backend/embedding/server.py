"""Run the local multilingual-E5 embedding service."""

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODEL = "Xenova/multilingual-e5-small"
REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78"
PROFILE = f"{MODEL}@{REVISION}/model_quantized/mean-l2-v1"
MAX_BATCH = 8
MAX_BODY_BYTES = 2 * 1024 * 1024
ARTIFACTS = {
    "onnx/model_quantized.onnx": "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
    "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
}


def model_artifact(cache, filename, checksum):
    path = cache / Path(filename).name
    if path.exists():
        with path.open("rb") as artifact:
            if hashlib.file_digest(artifact, "sha256").hexdigest() == checksum:
                return path

    url = f"https://huggingface.co/{MODEL}/resolve/{REVISION}/{filename}?download=true"
    print(f"Downloading {MODEL}/{filename}", flush=True)
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temporary:
        temporary_path = Path(temporary.name)
        try:
            with urlopen(url, timeout=60) as response:
                shutil.copyfileobj(response, temporary)
            temporary.flush()
            with temporary_path.open("rb") as artifact:
                if hashlib.file_digest(artifact, "sha256").hexdigest() != checksum:
                    raise ValueError(f"Model artifact checksum mismatch: {filename}")
            temporary_path.replace(path)
        finally:
            temporary_path.unlink(missing_ok=True)
    return path


class EmbeddingModel:
    def __init__(self, cache):
        cache.mkdir(parents=True, exist_ok=True)
        weights, tokenizer = (
            model_artifact(cache, filename, checksum)
            for filename, checksum in ARTIFACTS.items()
        )
        self.tokenizer = Tokenizer.from_file(str(tokenizer))
        self.tokenizer.enable_truncation(max_length=512)
        self.tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self.session = ort.InferenceSession(
            weights, sess_options=options, providers=["CPUExecutionProvider"]
        )

    def embed(self, kind, texts):
        tokens = self.tokenizer.encode_batch([f"{kind}: {text}" for text in texts])
        inputs = {
            "input_ids": np.array([token.ids for token in tokens], dtype=np.int64),
            "attention_mask": np.array([token.attention_mask for token in tokens], dtype=np.int64),
            "token_type_ids": np.array([token.type_ids for token in tokens], dtype=np.int64),
        }
        hidden_states, = self.session.run(["last_hidden_state"], inputs)
        mask = inputs["attention_mask"][..., None]
        pooled = (hidden_states * mask).sum(axis=1) / mask.sum(axis=1)
        normalized = pooled / np.linalg.norm(pooled, axis=1, keepdims=True)
        return normalized.astype(np.float32).tolist()


class EmbeddingHandler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(10)
        super().setup()

    def send_json(self, status, body):
        payload = json.dumps(body, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"profile": PROFILE, "dimensions": 384})
        else:
            self.send_json(404, {"error": "Unknown endpoint"})

    def do_POST(self):
        if self.path != "/embed":
            self.send_json(404, {"error": "Unknown endpoint"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY_BYTES:
                self.send_json(413, {"error": "Invalid request size"})
                return
            request = json.loads(self.rfile.read(size))
            if not isinstance(request, dict):
                raise ValueError
            kind = request.get("kind")
            texts = request.get("texts")
            if kind not in ("query", "passage"):
                raise ValueError
            if not isinstance(texts, list) or not 0 < len(texts) <= MAX_BATCH:
                raise ValueError
            if any(not isinstance(text, str) or not text.strip() for text in texts):
                raise ValueError
        except (ValueError, UnicodeDecodeError):
            self.send_json(400, {"error": "Expected kind and a nonempty batch of texts"})
            return
        try:
            vectors = self.server.model.embed(kind, texts)
        except Exception as error:
            self.log_error("Embedding inference failed (%s)", type(error).__name__)
            self.send_json(500, {"error": "Embedding inference failed"})
            return
        self.send_json(200, {"profile": PROFILE, "vectors": vectors})


def main():
    cache_root = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=cache_root / "klac" / "embedding" / REVISION)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8274)
    args = parser.parse_args()
    with HTTPServer((args.host, args.port), EmbeddingHandler) as server:
        server.model = EmbeddingModel(args.cache)
        print(f"Embedding service listening on http://{args.host}:{args.port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
