import { useCallback, useEffect, useRef, useState } from "react";
import { maximumFileSize } from "./file-upload";

export type SharedPDF = { id: string; name: string; size: number };

type ListenerHandle = { remove(): Promise<void> };

type PDFSharePlugin = {
  pending(): Promise<{ files: SharedPDF[] }>;
  addListener(event: "pdfShareReceived", listener: () => void): ListenerHandle | Promise<ListenerHandle>;
  read(input: { id: string; offset: number }): Promise<{ base64: string; done: boolean }>;
  remove(input: { id: string }): Promise<void>;
};

function bridge() {
  return (window as Window & { Capacitor?: { Plugins?: { PDFShare?: PDFSharePlugin } } })
    .Capacitor?.Plugins?.PDFShare;
}

export function useSharedPDFs() {
  const [files, setFiles] = useState<SharedPDF[]>([]);
  const [error, setError] = useState("");
  const completed = useRef(new Set<string>());
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const plugin = bridge();
    if (!plugin) return;
    const revision = ++request.current;
    try {
      const { files } = await plugin.pending();
      if (request.current !== revision) return;
      setFiles(files.filter(file => !completed.current.has(file.id)));
      setError("");
    } catch {
      if (request.current === revision) setError("無法讀取分享的 PDF。");
    }
  }, []);

  useEffect(() => {
    const plugin = bridge();
    if (!plugin) return;
    const onResume = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const listener = Promise.resolve(plugin.addListener("pdfShareReceived", refresh));
    void listener.then(refresh, refresh);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      request.current++;
      document.removeEventListener("visibilitychange", onResume);
      void listener.then(handle => handle.remove()).catch(() => {});
    };
  }, [refresh]);

  const remove = useCallback(async (id: string) => {
    await bridge()?.remove({ id });
    completed.current.add(id);
    setFiles(current => current.filter(file => file.id !== id));
  }, []);

  return { file: files[0], error, refresh, remove };
}

export async function readSharedPDF(file: SharedPDF, signal: AbortSignal) {
  const plugin = bridge();
  if (!plugin) throw new Error("PDF share bridge unavailable");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  while (offset < file.size) {
    signal.throwIfAborted();
    const { base64, done } = await plugin.read({ id: file.id, offset });
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    offset += bytes.byteLength;
    if (!bytes.byteLength || offset > file.size || offset > maximumFileSize || done !== (offset === file.size)) {
      throw new Error("Incomplete shared PDF");
    }
    chunks.push(bytes);
  }
  return new File(chunks, file.name, { type: "application/pdf" });
}
