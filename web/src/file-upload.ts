import { useEffect, useRef, useState } from "react";
import { ApiError, type FileRecord, type WorkspaceApi } from "@zorid/core";

export const maximumFileSize = 32 * 1024 * 1024;
export const fileTooLarge = "檔案超過 32 MiB，請選擇較小的檔案。";

type UploadAttempt = {
  name: string;
  key: string;
  read: (signal: AbortSignal) => File | Promise<File>;
  shared?: true;
};

export function hasFiles(transfer: DataTransfer | null) {
  return Boolean(transfer && (transfer.types.includes("Files") || transfer.files.length > 0));
}

export function useFileUpload(api: WorkspaceApi, objectId: string | undefined,
  onUpload: (result: FileRecord, attempt: UploadAttempt) => void) {
  const uploading = useRef<AbortController | null>(null);
  const uploadComplete = useRef(onUpload);
  useEffect(() => { uploadComplete.current = onUpload; }, [onUpload]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [attempt, setAttempt] = useState<UploadAttempt>();

  useEffect(() => () => uploading.current?.abort(), [api, objectId]);

  async function upload(next: UploadAttempt) {
    if (uploading.current) return;
    const controller = new AbortController();
    uploading.current = controller;
    setAttempt(next);
    setPending(true);
    setError("");
    setAnnouncement(`正在上傳 ${next.name}…`);
    try {
      const file = await next.read(controller.signal);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
      const result = await api.uploadFile(file, next.key, objectId, signal);
      if (controller.signal.aborted) return;
      setAttempt(undefined);
      setAnnouncement(`已上傳 ${next.name}。`);
      uploadComplete.current(result, next);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setAnnouncement("");
      setError(reason instanceof ApiError ? reason.message : "上傳失敗。請檢查網路連線後重試。");
    } finally {
      uploading.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  function select(files: FileList | null) {
    if (!files?.length || uploading.current) return;
    if (files.length !== 1 || files[0].size > maximumFileSize) {
      setAnnouncement("");
      setAttempt(undefined);
      setError(files.length !== 1 ? "請一次上傳一個檔案。" : fileTooLarge);
      return;
    }
    const file = files[0];
    void upload({ name: file.name, key: crypto.randomUUID(), read: () => file });
  }

  function reset() {
    setAttempt(undefined);
    setAnnouncement("");
    setError("");
  }

  return { pending, error, announcement, attempt, upload, select, reset };
}
