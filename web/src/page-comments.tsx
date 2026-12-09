import { ApiError, operationKey, type CommentAnchor, type CommentThread, type WorkspaceApi } from "@zorid/core";
import { MessageSquare, MessageSquareQuote, X } from "lucide-react";
import {
  createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode,
} from "react";
import { Button } from "./ui/button";
import "./page-comments.css";

interface Discussion {
  api: WorkspaceApi;
  objectId: string;
  panelId: string;
  open: boolean;
  toggle: () => void;
  toggleRef: React.RefObject<HTMLButtonElement | null>;
  threads: CommentThread[];
  activeThread: string | undefined;
  activateThread: (id: string) => void;
  locationRequest: { id: string } | undefined;
  draftAnchor: CommentAnchor | undefined;
  annotate: (anchor: CommentAnchor) => void;
  missing: ReadonlySet<string>;
  setMissing: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
}

const PageDiscussion = createContext<Discussion | null>(null);
export const usePageDiscussion = () => useContext(PageDiscussion);
const utf8 = new TextEncoder();
const commentDate = new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short" });

function commentError(reason: unknown, fallback: string) {
  if (reason instanceof ApiError && reason.status === 403) return "你沒有執行這項留言操作的權限。";
  return fallback;
}

export function PageComments({ api, objectId, file, children }: {
  api: WorkspaceApi;
  objectId: string;
  file?: boolean;
  children: ReactNode;
}) {
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [activeThread, setActiveThread] = useState<string>();
  const [locationRequest, setLocationRequest] = useState<{ id: string }>();
  const [draftAnchor, setDraftAnchor] = useState<CommentAnchor>();
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [focusRequest, setFocusRequest] = useState<{ target: "heading" | "draft" | "thread"; id?: string }>();
  const [canReply, setCanReply] = useState(true);
  const revision = useRef(0);
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const draft = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;
    async function load() {
      if (fetching || panel.current?.closest("[inert]")) return;
      fetching = true;
      const requestedRevision = revision.current;
      try {
        const result = await api.listCommentThreads(objectId, controller.signal);
        if (controller.signal.aborted || requestedRevision !== revision.current) return;
        setThreads(result.threads);
        setLoaded(true);
        setLoadError("");
        setCanReply(true);
      } catch (reason) {
        if (controller.signal.aborted || requestedRevision !== revision.current) return;
        setLoadError(commentError(reason, "無法載入留言，請重試。"));
        setCanReply(!(reason instanceof ApiError && [401, 403, 404].includes(reason.status)));
      } finally {
        fetching = false;
      }
    }
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 10_000);
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [api, objectId, retry]);

  useEffect(() => {
    if (!open || !focusRequest) return;
    if (focusRequest.target === "draft") draft.current?.focus();
    else if (focusRequest.target === "heading") heading.current?.focus();
    else panel.current?.querySelector<HTMLElement>(`[data-comment-thread="${CSS.escape(focusRequest.id ?? "")}"]`)?.focus();
  }, [open, focusRequest]);

  function updateThread(thread: CommentThread) {
    revision.current++;
    setThreads(previous => previous.some(value => value.id === thread.id)
      ? previous.map(value => value.id === thread.id ? thread : value)
      : [...previous, thread]);
  }

  function close() {
    setOpen(false);
    setActiveThread(undefined);
    toggle.current?.focus();
  }

  function activateThread(id: string) {
    setOpen(true);
    setActiveThread(id);
    setFocusRequest({ target: "thread", id });
  }

  const discussion = {
    api, objectId, panelId, open, toggleRef: toggle, threads, activeThread, activateThread, locationRequest, draftAnchor,
    toggle() {
      if (open) close();
      else {
        setOpen(true);
        setFocusRequest({ target: "heading" });
        setRetry(value => value + 1);
      }
    },
    annotate(anchor: CommentAnchor) {
      setActiveThread(undefined);
      setDraftAnchor(anchor);
      setOpen(true);
      setFocusRequest({ target: "draft" });
    },
    missing, setMissing,
  };

  return <PageDiscussion.Provider value={discussion}>
    <div className="page-comments-surface" data-file-discussion={file || undefined}>
      {!file && <div className="page-comments-actions"><PageCommentsToggle /></div>}
      <div className="page-comments-layout" data-discussion-open={open || undefined}>
        <div className="page-comments-content">{children}</div>
        <aside aria-labelledby={panelId + "-heading"} id={panelId} ref={panel}
          className="page-comments-panel" hidden={!open}
          onKeyDown={event => {
            if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              close();
            }
          }}>
          <div className="page-comments-header">
            <h2 ref={heading} tabIndex={-1} id={panelId + "-heading"}>留言</h2>
            <Button iconOnly variant="ghost" aria-label="關閉留言" title="關閉留言" onClick={close}>
              <X size={18} aria-hidden="true" />
            </Button>
          </div>
          {loadError ? <div className="page-comments-status">
            <p role="alert">{loadError}</p>
            <Button variant="ghost" onClick={() => setRetry(value => value + 1)}>重試</Button>
          </div> : !loaded ? <p className="page-comments-status" role="status">載入留言中…</p>
            : !threads.length && <p className="page-comments-status">尚無留言</p>}
          <ol className="page-comments-threads">
            {threads.map(thread => (
              <li key={thread.id} className="page-comment-thread" tabIndex={-1}
                data-comment-thread={thread.id} data-active={thread.id === activeThread || undefined}>
                {thread.anchor && <div className="page-comment-quote">
                  <MessageSquareQuote size={16} aria-hidden="true" />
                  {missing.has(thread.id) ? <div>
                    <span className="page-comment-quote-missing">找不到原文</span>
                    <blockquote>{thread.anchor.quote}</blockquote>
                  </div> : <Button variant="ghost" onClick={() => {
                    setActiveThread(thread.id);
                    setLocationRequest({ id: thread.id });
                  }} title="在正文中定位引文">{thread.anchor.quote}</Button>}
                </div>}
                <ol className="page-comment-messages">
                  {thread.comments.map(comment => (
                    <li key={comment.id}>
                      <div className="page-comment-byline">
                        <span title={comment.authorId}>{comment.authorId}</span>
                        <time dateTime={comment.createdAt}>{commentDate.format(new Date(comment.createdAt))}</time>
                      </div>
                      <p>{comment.body}</p>
                    </li>
                  ))}
                </ol>
                {canReply && <ThreadReply active={thread.id === activeThread} threadId={thread.id}
                  onOpen={() => setActiveThread(thread.id)} onSaved={updateThread} />}
              </li>
            ))}
          </ol>
          {canReply && <div className="page-comments-draft">
            {draftAnchor && <div className="page-comment-quote">
              <MessageSquareQuote size={16} aria-hidden="true" />
              <blockquote>{draftAnchor.quote}</blockquote>
              <Button iconOnly variant="ghost" aria-label="移除引文" title="移除引文" onClick={() => {
                setDraftAnchor(undefined);
                draft.current?.focus();
              }}><X size={15} aria-hidden="true" /></Button>
            </div>}
            <CommentForm textareaRef={draft} label={draftAnchor ? "選取文字留言" : "頁面留言"} submitLabel="送出留言"
              submit={(body, key) => api.createCommentThread(objectId, { body, anchor: draftAnchor }, key)}
              identity={draftAnchor} onSaved={thread => {
                updateThread(thread);
                setDraftAnchor(undefined);
                activateThread(thread.id);
              }} />
          </div>}
        </aside>
      </div>
    </div>
  </PageDiscussion.Provider>;
}

export function PageCommentsToggle() {
  const discussion = usePageDiscussion();
  if (!discussion) return null;
  return <Button aria-label="頁面留言" title="頁面留言" variant="ghost" ref={discussion.toggleRef}
    aria-expanded={discussion.open} aria-controls={discussion.panelId} onClick={discussion.toggle}>
    <MessageSquare size={16} aria-hidden="true" /> 留言
  </Button>;
}

function ThreadReply({ active, threadId, onOpen, onSaved }: {
  active: boolean;
  threadId: string;
  onOpen: () => void;
  onSaved: (thread: CommentThread) => void;
}) {
  const [replying, setReplying] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { api, objectId } = usePageDiscussion()!;
  useEffect(() => {
    if (replying && active) field.current?.focus();
  }, [active, replying]);

  return <>
    {!replying && <Button ref={button} variant="ghost" onClick={() => {
      setReplying(true);
      onOpen();
    }}>回覆</Button>}
    <div hidden={!replying}>
      <CommentForm textareaRef={field} label="回覆留言" submitLabel="送出回覆"
        onCancel={() => {
          setReplying(false);
          requestAnimationFrame(() => button.current?.focus());
        }}
        submit={(body, key) => api.replyToCommentThread(objectId, threadId, { body }, key)}
        onSaved={thread => {
          onSaved(thread);
          setReplying(false);
          requestAnimationFrame(() => button.current?.focus());
        }} />
    </div>
  </>;
}

function CommentForm({ textareaRef, label, submitLabel, submit, identity, onSaved, onCancel }: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  label: string;
  submitLabel: string;
  submit: (body: string, key: string) => Promise<CommentThread>;
  identity?: CommentAnchor;
  onSaved: (thread: CommentThread) => void;
  onCancel?: () => void;
}) {
  const key = useRef(operationKey());
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const fieldId = useId();
  const tooLong = utf8.encode(value.trim()).length > 16 * 1024
    || utf8.encode(JSON.stringify({ body: value.trim(), anchor: identity })).length > 64 * 1024;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = value.trim();
    if (!body || tooLong || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      onSaved(await submit(body, key.current([identity, body])));
      setValue("");
      key.current = operationKey();
    } catch (reason) {
      setError(commentError(reason, "無法送出留言，請重試。"));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <form className="page-comment-form" onSubmit={save}>
    <label className="visually-hidden" htmlFor={fieldId}>{label}</label>
    <textarea id={fieldId} ref={textareaRef} value={value} rows={2} maxLength={16 * 1024} aria-invalid={tooLong || undefined}
      readOnly={busy} placeholder={label === "回覆留言" ? "撰寫回覆…" : "撰寫留言…"}
      onChange={event => setValue(event.target.value)} />
    {(tooLong || error) && <p role="alert">{tooLong ? "留言超過長度限制，請縮短後再送出。" : error}</p>}
    <div className="page-comment-form-actions">
      {onCancel && <Button variant="ghost" disabled={busy} onClick={onCancel}>取消</Button>}
      <Button type="submit" variant="solid" disabled={busy || tooLong || !value.trim()}>{busy ? "送出中…" : submitLabel}</Button>
    </div>
  </form>;
}
