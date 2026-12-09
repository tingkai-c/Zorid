import { useContext, useEffect, useRef, useState } from "react";
import { ApiError, type FileVersion, type WorkspaceApi, type WorkspaceObject } from "@zorid/core";
import { sourceHref, type SourceRef } from "@zorid/core/source";
import { Download, Link } from "lucide-react";
import PDFPage from "./pdf-page";
import { Button } from "./ui/button";
import { TabFilePosition } from "./workspace-tabs";
import "./files.css";

function needsPDFRenderer() {
  return !navigator.pdfViewerEnabled && location.protocol !== "klac:";
}

function failure(reason: unknown, fallback: string) {
  return reason instanceof ApiError ? reason.message : fallback;
}

function isPDF(version: FileVersion) {
  return version.contentType.split(";")[0].trim().toLowerCase() === "application/pdf";
}

function FileContent({ api, item, version, initialPage }: {
  api: WorkspaceApi;
  item: WorkspaceObject;
  version: FileVersion;
  initialPage?: number;
}) {
  const position = useContext(TabFilePosition);
  const [preview, setPreview] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [downloadError, setDownloadError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [page, setPage] = useState(initialPage ?? 1);
  const [pageInput, setPageInput] = useState(String(initialPage ?? 1));
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const downloadRequest = useRef<AbortController | null>(null);
  const objectId = item.id;
  const versionId = version.id;
  const pdf = isPDF(version);

  useEffect(() => () => downloadRequest.current?.abort(), []);

  useEffect(() => {
    if (!pdf) return;
    const controller = new AbortController();
    let url = "";
    setPreview("");
    setPreviewError("");
    void api.downloadFile(objectId, versionId, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      setPreview(url);
    }).catch(reason => {
      if (!controller.signal.aborted) setPreviewError(failure(reason, "無法載入 PDF 預覽。請重試或下載原檔。"));
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, objectId, pdf, previewAttempt, versionId]);

  async function download() {
    if (downloadRequest.current) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setDownloadError("");
    setDownloading(true);
    try {
      const contents = await api.downloadFile(objectId, versionId, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([contents], { type: "application/octet-stream" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = version.filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (reason) {
      if (!controller.signal.aborted) setDownloadError(failure(reason, "下載失敗。請檢查網路連線後重試。"));
    } finally {
      downloadRequest.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  }

  async function copySource() {
    setCopyStatus(undefined);
    try {
      const href = sourceHref({
        workspaceId: item.workspaceId, objectId, versionId, page: pdf ? page : undefined,
      });
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return <>
    <div className="file-toolbar">
      <div className="file-actions">
        <Button iconOnly={pdf} aria-label={pdf ? "複製來源連結" : undefined} title={pdf ? "複製來源連結" : undefined}
          onClick={() => void copySource()}><Link size={16} aria-hidden="true" />{!pdf && "複製來源連結"}</Button>
        <Button iconOnly={pdf} aria-label={pdf ? "下載原檔" : undefined} title={pdf ? "下載原檔" : undefined}
          disabled={downloading} onClick={() => void download()}>
          <Download size={16} aria-hidden="true" />{!pdf && (downloading ? "下載中…" : "下載原檔")}
        </Button>
      </div>
      {pdf && <form className="file-page-control" onSubmit={event => {
        event.preventDefault();
        const next = Number(pageInput);
        if (!Number.isSafeInteger(next) || next < 1) return;
        setPage(next);
        position?.save({ versionId, page: next });
        setPreviewError("");
        setPageInput(String(next));
        setCopyStatus(undefined);
      }}>
        <label>PDF 頁碼
          <input type="number" inputMode="numeric" min={1} max={Number.MAX_SAFE_INTEGER} required
            value={pageInput} onChange={event => setPageInput(event.currentTarget.value)} />
        </label>
        <Button type="submit" disabled={Number(pageInput) === page}>跳至頁面</Button>
      </form>}
    </div>
    {downloadError && <p role="alert">{downloadError}</p>}
    {copyStatus === "copied" && <p className="visually-hidden" role="status">已複製來源連結。</p>}
    {copyStatus === "failed" && <p role="alert">無法複製來源連結。請檢查剪貼簿權限後重試。</p>}
    {pdf ? (
      previewError ? <div className="actions">
        <p role="alert">{previewError}</p>
        <Button onClick={() => setPreviewAttempt(current => current + 1)}>重試預覽</Button>
      </div> : preview ? needsPDFRenderer() ? (
        <PDFPage key={preview} url={preview} page={page} failed={setPreviewError} />
      ) : <iframe key={page} className="file-pdf"
        src={`${preview}#page=${page}&toolbar=0&navpanes=0&view=FitH`} title="PDF 預覽" />
        : <p role="status">載入 PDF 預覽中…</p>
    ) : <p className="hint">此格式可下載原檔查看。</p>}
  </>;
}

export function FileOriginal({ api, item, source }: {
  api: WorkspaceApi;
  item: WorkspaceObject;
  source?: SourceRef;
}) {
  const position = useContext(TabFilePosition);
  const [file, setFile] = useState<FileVersion | null>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const objectId = item.id;
  const versionId = source?.versionId;

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api.getFile(objectId, controller.signal, versionId).then(result => {
      if (!controller.signal.aborted) setFile(result.currentVersion);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof ApiError && reason.status === 404
        ? "找不到指定的檔案。"
        : failure(reason, "無法載入檔案。請檢查網路連線後重試。"));
    });
    return () => controller.abort();
  }, [api, objectId, versionId, retry]);

  return <section className="file-original" aria-label="原檔">
    {error ? <div className="actions">
      <p role="alert">{error}</p>
      <Button onClick={() => setRetry(current => current + 1)}>重新載入檔案</Button>
    </div> : file && (!source?.page || isPDF(file)) ? (
      <FileContent key={file.id} api={api} item={item} version={file}
        initialPage={position?.current?.versionId === file.id ? position.current.page ?? source?.page : source?.page} />
    ) : file === undefined ? (
      <p role="status">載入檔案中…</p>
    ) : <p className="hint">{source?.page ? "找不到來源指定的 PDF 頁面。" : "這個物件沒有原檔。"}</p>}
  </section>;
}


export function FileBlockSource({ api, objectId, blockId }: {
  api: WorkspaceApi;
  objectId: string;
  blockId: string;
}) {
  const [block, setBlock] = useState<{ text: string; source?: SourceRef }>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void api.getBlock(objectId, blockId, controller.signal).then(result => {
      if (!controller.signal.aborted) setBlock(result.block);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof ApiError && reason.status === 404
        ? "找不到來源區塊。"
        : failure(reason, "無法載入來源區塊。"));
    });
    return () => controller.abort();
  }, [api, objectId, blockId]);

  return <section className="file-block-source" aria-label="來源區塊">
    {error ? <p role="alert">{error}</p> : block ? (
      block.source ? <a href={sourceHref(block.source)}>{block.text || "開啟來源"}</a> : <p>{block.text}</p>
    ) : <p role="status">載入來源區塊中…</p>}
  </section>;
}
