import { useEffect, useRef, useState } from "react";
import type { WorkspaceApi, WorkspaceObject } from "@zorid/core";
import { Upload } from "lucide-react";
import { fileTooLarge, hasFiles, maximumFileSize, useFileUpload } from "./file-upload";
import { readSharedPDF, useSharedPDFs } from "./pdf-share";
import { Button } from "./ui/button";

type SharedPDFs = ReturnType<typeof useSharedPDFs>;

export function SharedPDFNotice({ share }: { share: SharedPDFs }) {
  return <>
    {share.file && <p className="shared-pdf-login" role="status">
      選擇要匯入 {share.file.name} 的工作空間。
    </p>}
    {share.error && <div className="actions shared-pdf-login">
      <p role="alert">{share.error}</p>
      <Button onClick={() => void share.refresh()}>重新讀取</Button>
    </div>}
  </>;
}

export function WorkspaceImport({ api, workspaceId, share, chooseWorkspace, onUpload }: {
  api: WorkspaceApi;
  workspaceId: string;
  share: SharedPDFs;
  chooseWorkspace: () => void;
  onUpload: (item: WorkspaceObject) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const upload = useFileUpload(api, undefined, ({ id, title, workspaceId, version }, attempt) => {
    upload.reset();
    if (attempt.shared) void removeShared(attempt.key);
    onUpload({ id, title, workspaceId, version, kind: "file" });
  });

  const latest = useRef(upload);
  useEffect(() => { latest.current = upload; });

  useEffect(() => {
    function localUpload(target: EventTarget | null) {
      return target instanceof Element && target.closest("[data-file-drop]");
    }
    function over(event: DragEvent) {
      if (!hasFiles(event.dataTransfer)) return;
      if (localUpload(event.target)) {
        setDragging(false);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const canDrop = !latest.current.pending && !latest.current.attempt;
      if (event.dataTransfer) event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
      setDragging(canDrop);
    }
    function drop(event: DragEvent) {
      if (!hasFiles(event.dataTransfer)) return;
      setDragging(false);
      if (localUpload(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!latest.current.attempt) latest.current.select(event.dataTransfer?.files ?? null);
    }
    function clear() { setDragging(false); }
    function leaveWindow(event: DragEvent) {
      if (!event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0
        || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight)) clear();
    }
    window.addEventListener("dragover", over, true);
    window.addEventListener("drop", drop, true);
    window.addEventListener("dragleave", leaveWindow);
    window.addEventListener("dragend", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("dragover", over, true);
      window.removeEventListener("drop", drop, true);
      window.removeEventListener("dragleave", leaveWindow);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("blur", clear);
    };
  }, []);

  async function removeShared(id: string) {
    setRemoving(true);
    setRemoveError("");
    try {
      await share.remove(id);
    } catch {
      setRemoveError("無法從分享清單移除 PDF。請重試。");
    } finally {
      setRemoving(false);
    }
  }

  const file = share.file;
  const invalidSize = file && (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maximumFileSize);
  const shareActions = file && !upload.attempt && !removing;
  return <>
    {dragging && <div className="workspace-drop-overlay" aria-hidden="true">
      <span><Upload size={18} />放開以上傳至檔案庫</span>
    </div>}
    {(shareActions || share.error || removeError || upload.error || upload.announcement) && <div className="workspace-import">
      {shareActions && <>
        <p>將 <strong>{file.name}</strong> 匯入 <strong>{workspaceId}</strong></p>
        {invalidSize && <p role="alert">{file.size > maximumFileSize ? fileTooLarge : "分享的 PDF 沒有可匯入的內容。"}</p>}
        <div className="actions">
          <Button variant="solid" disabled={invalidSize} onClick={() => void upload.upload({
            name: file.name, key: file.id, shared: true, read: signal => readSharedPDF(file, signal),
          })}>匯入 PDF</Button>
          <Button onClick={chooseWorkspace}>選擇其他工作空間</Button>
          <Button variant="ghost" onClick={() => void removeShared(file.id)}>略過這份 PDF</Button>
        </div>
      </>}
      {share.error && <div className="actions">
        <p role="alert">{share.error}</p>
        <Button onClick={() => void share.refresh()}>重新讀取</Button>
      </div>}
      {removeError && <p role="alert">{removeError}</p>}
      {upload.announcement && <p role="status">{upload.announcement}</p>}
      {upload.error && <p role="alert">{upload.error}</p>}
      {upload.error && upload.attempt && <div className="actions">
        <Button variant="solid" onClick={() => upload.attempt && void upload.upload(upload.attempt)}>重試上傳</Button>
        <Button variant="ghost" onClick={upload.reset}>取消</Button>
      </div>}
    </div>}
  </>;
}
