import { useEffect, useId, useRef, useState } from "react";
import { ApiError, type FileRecord, type FileVersion, type WorkspaceApi, type WorkspaceObject } from "@klac/core";
import { sourceHref, type SourceRef } from "@klac/core/source";
import { Download, Link, Upload } from "lucide-react";
import { ObjectIcon } from "./object-links";
import { Button } from "./ui/button";
import "./files.css";

const pageSize = 25;
const maximumFileSize = 32 * 1024 * 1024;

function failure(reason: unknown, fallback: string) {
  return reason instanceof ApiError ? reason.message : fallback;
}

function UploadFile({ api, objectId, onUpload }: {
  api: WorkspaceApi;
  objectId?: string;
  onUpload: (result: FileRecord) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const uploading = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [attempt, setAttempt] = useState<{ file: File; key: string }>();

  useEffect(() => () => uploading.current?.abort(), []);

  async function upload(next: NonNullable<typeof attempt>) {
    if (uploading.current) return;
    const controller = new AbortController();
    uploading.current = controller;
    setAttempt(next);
    setPending(true);
    setError("");
    setAnnouncement(`正在上傳 ${next.file.name}…`);
    try {
      const result = await api.uploadFile(next.file, next.key, objectId, controller.signal);
      if (controller.signal.aborted) return;
      setAttempt(undefined);
      setAnnouncement(`已上傳 ${next.file.name}。`);
      onUpload(result);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setAnnouncement("");
      setError(failure(reason, "上傳失敗。請檢查網路連線後重試。"));
    } finally {
      uploading.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  function select(files: FileList | null) {
    if (!files?.length || uploading.current) return;
    setAnnouncement("");
    if (files.length !== 1 || files[0].size > maximumFileSize) {
      setAttempt(undefined);
      setError(files.length !== 1 ? "請一次上傳一個檔案。" : "檔案超過 32 MiB，請選擇較小的檔案。");
      return;
    }
    void upload({ file: files[0], key: crypto.randomUUID() });
  }

  return <div className="file-drop" data-file-drop data-dragging={dragging || undefined}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = pending ? "none" : "copy";
      if (!pending) setDragging(true);
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
        setDragging(false);
      }
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes("Files") && !event.dataTransfer.files.length) return;
      event.preventDefault();
      setDragging(false);
      select(event.dataTransfer.files);
    }}>
    <div className="file-drop-actions">
      <p className="hint">{objectId ? "拖曳檔案到這裡以上傳新版" : "拖曳檔案到這裡上傳"}<br />單一檔案上限 32 MiB</p>
      <input type="file" hidden ref={input} disabled={pending} onChange={event => {
        select(event.currentTarget.files);
        event.currentTarget.value = "";
      }} />
      <Button variant={objectId ? "outline" : "solid"} disabled={pending} onClick={() => input.current?.click()}>
        <Upload size={16} aria-hidden="true" />{objectId ? "上傳新版" : "選擇檔案"}
      </Button>
    </div>
    {announcement && <p role="status">{announcement}</p>}
    {error && <p role="alert">{error}</p>}
    {error && attempt && <Button onClick={() => void upload(attempt)}>重試上傳</Button>}
  </div>;
}

export function FileLibrary({ api, open, published, showIndex }: {
  api: WorkspaceApi;
  open: (item: WorkspaceObject) => void;
  published: () => void;
  showIndex: () => void;
}) {
  const [page, setPage] = useState<{ items: WorkspaceObject[]; nextOffset: number | null }>();
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void api.query({ kind: "file" }, pageSize, offset, controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(failure(reason, "無法載入檔案。請檢查網路連線後重試。"));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [api, offset, revision]);

  return <>
    <div className="file-library-tools">
      <Button variant="ghost" onClick={showIndex}>索引狀態</Button>
    </div>
    <UploadFile api={api} onUpload={result => {
      const { id, title, workspaceId, version } = result;
      const item: WorkspaceObject = { id, title, workspaceId, version, kind: "file" };
      setPage(current => ({
        items: [item, ...(offset === 0 ? current?.items ?? [] : []).filter(entry => entry.id !== item.id)],
        nextOffset: offset === 0 ? current?.nextOffset ?? null : null,
      }));
      setOffset(0);
      setRevision(current => current + 1);
      published();
    }} />
    <div className="file-library" aria-busy={loading}>
      {error && <div className="actions">
        <p role="alert">{error}</p>
        <Button onClick={() => setRevision(current => current + 1)}>重新載入</Button>
      </div>}
      {loading && !page && <p role="status">載入檔案中…</p>}
      {!loading && !error && page?.items.length === 0 && <p className="hint">檔案庫目前沒有檔案。</p>}
      {page && <ul className="file-library-list">
        {page.items.map(item => <li key={item.id}>
          <ObjectIcon kind="file" />
          <div>
            <a href={`?${new URLSearchParams({ workspace: item.workspaceId, object: item.id })}`}
              onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                open(item);
              }}>{item.title}</a>
            <p><span lang="en">Object ID</span> <code>{item.id}</code></p>
          </div>
        </li>)}
      </ul>}
      {page && (offset > 0 || page.nextOffset !== null) && <nav className="pager" aria-label="檔案庫分頁">
        <Button disabled={loading || offset === 0} onClick={() => setOffset(offset - pageSize)}>上一頁</Button>
        <Button disabled={loading || page.nextOffset === null}
          onClick={() => { if (page.nextOffset !== null) setOffset(page.nextOffset); }}>下一頁</Button>
      </nav>}
    </div>
  </>;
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
    <div className="file-content-actions">
      <p className="hint">{version.filename}</p>
      <div className="file-actions">
        <Button onClick={() => void copySource()}><Link size={16} aria-hidden="true" />複製來源連結</Button>
        <Button disabled={downloading} onClick={() => void download()}>
          <Download size={16} aria-hidden="true" />{downloading ? "下載中…" : "下載原檔"}
        </Button>
      </div>
    </div>
    {downloadError && <p role="alert">{downloadError}</p>}
    {copyStatus === "copied" && <p role="status">已複製來源連結。</p>}
    {copyStatus === "failed" && <p role="alert">無法複製來源連結。請檢查剪貼簿權限後重試。</p>}
    {pdf && <form className="file-page-control" onSubmit={event => {
      event.preventDefault();
      const next = Number(pageInput);
      if (!Number.isSafeInteger(next) || next < 1) return;
      setPage(next);
      setPageInput(String(next));
      setCopyStatus(undefined);
    }}>
      <label>PDF 頁碼
        <input type="number" inputMode="numeric" min={1} max={Number.MAX_SAFE_INTEGER} required
          value={pageInput} onChange={event => setPageInput(event.currentTarget.value)} />
      </label>
      <Button type="submit" disabled={Number(pageInput) === page}>跳至頁面</Button>
    </form>}
    {pdf ? (
      previewError ? <div className="actions">
        <p role="alert">{previewError}</p>
        <Button onClick={() => setPreviewAttempt(current => current + 1)}>重試預覽</Button>
      </div> : preview ? <iframe key={page} className="file-pdf"
        src={`${preview}#page=${page}&toolbar=0&navpanes=0&view=FitH`} title="PDF 預覽" />
        : <p role="status">載入 PDF 預覽中…</p>
    ) : <p className="hint">此格式可下載原檔查看。</p>}
  </>;
}

export function FileOriginal({ api, item, update, source }: {
  api: WorkspaceApi;
  item: WorkspaceObject;
  update: (item: WorkspaceObject) => void;
  source?: SourceRef;
}) {
  const [versions, setVersions] = useState<FileVersion[]>();
  const [versionId, setVersionId] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const versionSelectId = useId();
  const objectId = item.id;

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api.fileVersions(objectId, controller.signal).then(result => {
      if (!controller.signal.aborted) setVersions(result.items);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(failure(reason, "無法載入檔案版本。請檢查網路連線後重試。"));
    });
    return () => controller.abort();
  }, [api, objectId, revision]);

  const pinnedVersionId = source?.versionId;
  const version = pinnedVersionId
    ? versions?.find(entry => entry.id === pinnedVersionId)
    : versions?.find(entry => entry.id === versionId) ?? versions?.[0];
  const unavailable = pinnedVersionId && versions && (!version || (source?.page && !isPDF(version)));
  return <section className="file-original panel" aria-label="原檔">
    <h2>原檔</h2>
    {error && <div className="actions">
      <p role="alert">{error}</p>
      <Button onClick={() => setRevision(current => current + 1)}>重新載入版本</Button>
    </div>}
    {unavailable && <p role="alert">找不到來源指定的檔案版本或 PDF 頁面。</p>}
    {version && !unavailable && <div className="file-version">
      <div className="file-version-control">
        <label htmlFor={versionSelectId}>檔案版本</label>
        <select id={versionSelectId} value={version.id}
          onChange={event => {
            const nextId = event.currentTarget.value;
            if (pinnedVersionId) window.location.assign(sourceHref({
              workspaceId: item.workspaceId, objectId, versionId: nextId,
            }));
            else setVersionId(nextId);
          }}>
          {versions?.map((entry, index) => <option key={entry.id} value={entry.id}>
            {`第 ${entry.sequence} 版${index === 0 ? "（最新）" : ""}`}
          </option>)}
        </select>
      </div>
      <FileContent key={`${version.id}:${source?.page ?? ""}`} api={api}
        item={item} version={version} initialPage={source?.page} />
    </div>}
    {!pinnedVersionId && versions?.length === 0 && <p className="hint">這個物件尚未上傳原檔。</p>}
    {!error && !versions && <p role="status">載入檔案版本中…</p>}
    <UploadFile api={api} objectId={objectId} onUpload={result => {
      if (result.currentVersion) {
        const published = result.currentVersion;
        setVersions(current => [published, ...(current ?? []).filter(entry => entry.id !== published.id)]
          .sort((a, b) => b.sequence - a.sequence));
      }
      setVersionId("");
      setRevision(current => current + 1);
      if (result.version >= item.version) update({ ...item, title: result.title, version: result.version });
    }} />
  </section>;
}
