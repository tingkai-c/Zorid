import { workspaceApi } from "../workspace-session";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getNodeByKey, HISTORY_PUSH_TAG, type NodeKey } from "lexical";
import { ArrowUpRight, FileText, Link2, Trash2 } from "lucide-react";
import { type FileVersion, type Session, type WorkspaceApi, type WorkspaceObject } from "@zorid/core";
import { parseSource, sourceHref, type SourceRef } from "@zorid/core/source";
import { $isSourceNode, SourceNode } from "@zorid/core/source-node";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/button";
import { useBodyBlockTools } from "./block-tools";
import "./source-reference.css";

function FilePicker({ api, select }: { api: WorkspaceApi; select: (file: WorkspaceObject) => void }) {
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ items: WorkspaceObject[]; nextOffset: number | null }>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setPage(undefined);
    setError(false);
    void api.query({ kind: "file", titleContains: filter.trim() || undefined }, 10, offset, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setPage(result);
      }).catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [api, filter, offset, attempt]);

  return <div className="source-file-picker">
    <label>搜尋檔案
      <input type="search" value={filter} onChange={event => {
        setFilter(event.currentTarget.value);
        setOffset(0);
      }} />
    </label>
    {error ? <div className="actions">
      <p role="alert">無法載入檔案庫。</p>
      <Button onClick={() => setAttempt(current => current + 1)}>重試</Button>
    </div> : page === undefined ? <p role="status">載入檔案中…</p> : page.items.length === 0
      ? <p className="hint">沒有符合的檔案。</p>
      : <ul>{page.items.map(file => <li key={file.id}><Button variant="ghost"
          onClick={() => select(file)}>
          <FileText aria-hidden="true" />{file.title}
        </Button></li>)}</ul>}
    {page && (offset > 0 || page.nextOffset !== null) && <div className="actions">
      <Button disabled={offset === 0} onClick={() => setOffset(offset - 10)}>上一頁</Button>
      <Button disabled={page.nextOffset === null} onClick={() => {
        if (page.nextOffset !== null) setOffset(page.nextOffset);
      }}>下一頁</Button>
    </div>}
  </div>;
}

function SourcePicker({ api, workspaceId, select }: {
  api: WorkspaceApi;
  workspaceId: string;
  select: (source: SourceRef) => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [showFiles, setShowFiles] = useState(false);

  return <div className="source-picker">
    <form onSubmit={event => {
      event.preventDefault();
      const source = parseSource(value.trim());
      if (source?.workspaceId === workspaceId) select(source);
      else setError(source ? "請選用目前工作空間的來源。" : "請貼上 Zorid 的物件、檔案版本或區塊連結。");
    }}>
      <label>來源連結
        <input type="text" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false}
          value={value} onChange={event => {
            setValue(event.currentTarget.value);
            setError("");
          }} required />
      </label>
      <div className="actions">
        <Button variant="solid" type="submit" disabled={!value.trim()}>插入來源</Button>
        <Button aria-expanded={showFiles} onClick={() => setShowFiles(current => !current)}>
          {showFiles ? "收合檔案庫" : "從檔案庫選取"}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
    {showFiles && <FilePicker api={api} select={({ id, workspaceId }) => select({ objectId: id, workspaceId })} />}
  </div>;
}

function SourcePdf({ api, id, version, page }: {
  api: WorkspaceApi;
  id: string;
  version: FileVersion;
  page?: number;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let preview = "";
    void api.downloadFile(id, version.id, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      preview = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      setUrl(preview);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => {
      controller.abort();
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [api, id, version.id]);

  if (error) return <p role="alert">無法載入 PDF 預覽。請開啟來源或重新展開預覽。</p>;
  if (!url) return <p role="status">載入 PDF 預覽中…</p>;

  const fragment = new URLSearchParams({ toolbar: "0", navpanes: "0", view: "FitH" });
  if (page) fragment.set("page", String(page));
  return <iframe className="source-pdf" src={`${url}#${fragment}`} title="來源 PDF 預覽" />;
}

function SourceCard({ source, session, api, linkRef }: {
  source: SourceRef;
  session: Session;
  api: WorkspaceApi;
  linkRef: (link: HTMLAnchorElement | null) => void;
}) {
  const [item, setItem] = useState<WorkspaceObject>();
  const [version, setVersion] = useState<FileVersion | null>();
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const { objectId, versionId, workspaceId, blockId, page } = source;
  const sameWorkspace = workspaceId === session.workspaceId;

  useEffect(() => {
    if (!sameWorkspace) return;
    const controller = new AbortController();
    async function load() {
      try {
        const target = await api.get(objectId, controller.signal);
        if (controller.signal.aborted) return;
        setItem(target);
        if (target.kind !== "file" || blockId) return;
        if (versionId) {
          const result = await api.fileVersions(objectId, controller.signal);
          if (!controller.signal.aborted) {
            setVersion(result.items.find(entry => entry.id === versionId) ?? null);
          }
        } else {
          const targetFile = await api.getFile(objectId, controller.signal);
          if (!controller.signal.aborted) setVersion(targetFile.currentVersion);
        }
      } catch {
        if (!controller.signal.aborted) setError("無法載入來源資訊。");
      }
    }
    void load();
    return () => controller.abort();
  }, [api, objectId, versionId, sameWorkspace, blockId]);

  const pdf = version?.contentType.split(";")[0].trim().toLowerCase() === "application/pdf";
  const href = sourceHref(source);
  const detail = [
    versionId && version ? `第 ${version.sequence} 版` : undefined,
    page ? `第 ${page} 頁` : undefined,
    blockId ? "區塊連結" : undefined,
  ].filter(Boolean).join(" · ");
  return <>
    <div className="source-heading">
      {item?.kind === "file" && !blockId ? <FileText size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
      <a href={href} ref={linkRef} onClick={event => {
        if (!sameWorkspace || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (new URL(href, location.origin).href !== location.href) history.pushState(null, "", href);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }}>
        <span>{item?.title ?? "開啟來源"}</span><ArrowUpRight size={14} aria-hidden="true" />
      </a>
    </div>
    {detail && <p className="hint">{detail}</p>}
    {sameWorkspace && !item && !error && <p role="status">載入來源中…</p>}
    {!sameWorkspace && <p className="hint">其他工作空間</p>}
    {versionId && item && version === null && <p role="alert">找不到指定的檔案版本。</p>}
    {error && <p role="status">{error}</p>}
    {pdf && <Button aria-expanded={expanded} onClick={() => setExpanded(current => !current)}>
      {expanded ? "收合 PDF 預覽" : "顯示 PDF 預覽"}
    </Button>}
    {expanded && pdf && version && <SourcePdf api={api} id={objectId} version={version} page={page} />}
  </>;
}

interface Mount {
  host: HTMLElement;
  source: SourceRef | null;
}

export function SourceReferenceDecorators({ session }: { session: Session }) {
  const [editor] = useLexicalComposerContext();
  const { remove } = useBodyBlockTools();
  const api = useMemo(() => workspaceApi(session), [session]);
  const [mounts, setMounts] = useState<Map<NodeKey, Mount>>(() => new Map());
  const focusLink = useRef<NodeKey | null>(null);

  useEffect(() => editor.registerMutationListener(SourceNode, mutations => {
    const updated = new Map<NodeKey, Mount | null>();
    editor.read("latest", () => {
      for (const [key, mutation] of mutations) {
        const node = $getNodeByKey(key);
        const host = editor.getElementByKey(key);
        updated.set(key, mutation !== "destroyed" && host && $isSourceNode(node)
          ? { host, source: node.getSource() }
          : null);
      }
    });
    setMounts(current => {
      const next = new Map(current);
      for (const [key, entry] of updated) {
        if (entry) next.set(key, entry);
        else next.delete(key);
      }
      return next;
    });
  }, { skipInitialization: false }), [editor]);

  function setSource(key: NodeKey, source: SourceRef) {
    focusLink.current = key;
    editor.update(() => {
      const node = $getNodeByKey(key);
      if ($isSourceNode(node)) node.setSource(source);
    }, { tag: HISTORY_PUSH_TAG });
  }

  return [...mounts].map(([key, { host, source }]) => createPortal(
    <section data-source-reference contentEditable={false} className="source-reference" aria-label="來源引用">
      <div className="source-reference-details">
        {source ? <SourceCard key={sourceHref(source)} source={source} api={api} session={session}
          linkRef={link => {
            if (!link || focusLink.current !== key) return;
            focusLink.current = null;
            link.focus({ preventScroll: true });
          }} />
          : <SourcePicker api={api} workspaceId={session.workspaceId} select={value => setSource(key, value)} />}
      </div>
      <Button className="source-remove" iconOnly variant="ghost"
        title="移除來源引用" aria-label="移除來源引用"
        onClick={() => {
          remove(key);
          editor.focus();
        }}>
        <Trash2 aria-hidden="true" />
      </Button>
    </section>,
    host,
    key,
  ));
}
