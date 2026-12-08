import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ApiError, type IndexJob, type IndexJobPage, type WorkspaceApi } from "@zorid/core";
import { Button } from "./ui/button";
import "./index-jobs.css";

const states = {
  pending: "等待處理",
  running: "處理中",
  failed: "索引失敗",
  completed: "已完成",
};
const pageSize = 20;
const dateFormat = new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" });

function inProgress(job: IndexJob) {
  return job.state === "pending" || job.state === "running";
}

export function IndexJobs({ api }: { api: WorkspaceApi }) {
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<IndexJobPage>();
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [retrying, setRetrying] = useState<string>();
  const retry = useRef<AbortController | null>(null);
  const retryKeys = useRef(new Map<string, string>());

  useEffect(() => () => retry.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const page = await api.indexJobs(pageSize, offset, controller.signal);
        if (controller.signal.aborted) return;
        setResult(page);
        setLoadError("");
        if (page.items.some(inProgress)) timer = setTimeout(load, 2_000);
      } catch {
        if (!controller.signal.aborted) setLoadError("無法載入索引狀態。請重試。");
      }
    }
    void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, offset, refresh]);

  function changePage(page: number) {
    setResult(undefined);
    setLoadError("");
    setActionError("");
    setOffset(page);
  }

  async function requeue(job: IndexJob) {
    if (retry.current) return;
    const request = new AbortController();
    retry.current = request;
    const key = retryKeys.current.get(job.id) ?? crypto.randomUUID();
    retryKeys.current.set(job.id, key);
    setRetrying(job.id);
    setActionError("");
    try {
      const updated = await api.retryIndexJob(job.id, key, request.signal);
      if (request.signal.aborted) return;
      retryKeys.current.delete(job.id);
      setResult(previous => previous && ({
        ...previous,
        items: previous.items.map(item => item.id === updated.id ? updated : item),
      }));
      setRefresh(current => current + 1);
    } catch (reason) {
      if (request.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 409) {
        retryKeys.current.delete(job.id);
        setActionError("索引已排入佇列或正在處理。");
        setRefresh(current => current + 1);
      } else setActionError("無法安排索引。請重試。");
    } finally {
      retry.current = null;
      if (!request.signal.aborted) setRetrying(undefined);
    }
  }

  return <section className="index-jobs" aria-label="索引任務">
    <div className="index-jobs-bar">
      <Button onClick={() => setRefresh(current => current + 1)}>
        <RefreshCw aria-hidden="true" />重新整理狀態
      </Button>
    </div>
    {loadError && <p role="alert">{loadError}</p>}
    {actionError && <p role="alert">{actionError}</p>}
    {!result && !loadError && <p role="status">載入索引狀態中…</p>}
    {result?.items.length === 0 && <p className="hint">目前沒有索引任務。</p>}
    {!!result?.items.length && <ul className="index-job-list">
      {result.items.map(job => <li key={job.id} data-index-state={job.state}>
        <div className="index-job-identity">
          <p>{job.title}</p>
          <p className="hint">
            {job.kind === "file" ? "檔案擷取" : "文件索引"}
            {job.versionId && <> · <code>{job.versionId}</code></>}
          </p>
          {job.state === "failed" && job.lastError && <p className="index-job-error">{job.lastError}</p>}
        </div>
        <div className="index-job-progress">
          <span className="index-job-state" role="status">{states[job.state]}</span>
          <time dateTime={job.updatedAt}>{dateFormat.format(new Date(job.updatedAt))}</time>
        </div>
        <div className="index-job-action">
          {!inProgress(job) && <Button disabled={retrying !== undefined} onClick={() => void requeue(job)}>
            {retrying === job.id ? "處理中…" : job.state === "failed" ? "重試索引" : "重新索引"}
          </Button>}
        </div>
      </li>)}
    </ul>}
    {result && (offset > 0 || result.nextOffset !== null) && <nav className="pager" aria-label="索引任務分頁">
      <Button disabled={offset === 0 || retrying !== undefined} onClick={() => changePage(Math.max(0, offset - pageSize))}>
        上一頁
      </Button>
      <Button disabled={result.nextOffset === null || retrying !== undefined}
        onClick={() => { if (result.nextOffset !== null) changePage(result.nextOffset); }}>
        下一頁
      </Button>
    </nav>}
  </section>;
}
