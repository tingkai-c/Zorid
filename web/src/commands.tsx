import { ArrowUpRight, PanelRight, Search, Terminal, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { SearchMatch, SearchResponse, WorkspaceApi, WorkspaceObject } from "@zorid/core";
import { sourceHref, type SourceRef } from "@zorid/core/source";
import { ObjectIcon } from "./object-icon";
import { Button } from "./ui/button";
import "./commands.css";

export interface WorkspaceCommand {
  id: string;
  label: string;
  icon?: LucideIcon;
  keywords?: string[];
  run: () => void;
}
const kinds = {
  all: "全部",
  document: "文件",
  file: "檔案",
  collection: "集合",
  view: "檢視",
  command: "指令",
} as const;
type Kind = keyof typeof kinds;
type Entry = WorkspaceCommand & { item?: WorkspaceObject; match?: SearchMatch; sourceLink?: string };

function EntryIcon({ api, entry, size = 18 }: { api: WorkspaceApi; entry: Entry; size?: number }) {
  if (entry.item || entry.match) return <ObjectIcon api={api} kind={entry.item?.kind ?? entry.match?.objectKind} icon={entry.item?.icon} size={size} />;
  const Icon = entry.icon ?? Terminal;
  return <Icon size={size} aria-hidden="true" />;
}

function matchLabel(match: SearchMatch) {
  if (match.kind === "page") return `PDF 第 ${match.source.page} 頁`;
  return match.kind === "block" ? "正文" : "標題";
}

export function CommandMenu({
  commands,
  workspaceId,
  disabled = false,
  api,
  recent = [],
  openObject,
  openSource,
  openInTab,
  openRef,
}: {
  commands: WorkspaceCommand[];
  workspaceId: string;
  disabled?: boolean;
  api: WorkspaceApi;
  recent?: WorkspaceObject[];
  openObject: (item: WorkspaceObject) => void;
  openSource: (source: SourceRef) => void;
  openInTab: (href: string) => void;
  openRef?: RefObject<(() => void) | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const origin = useRef<HTMLElement | null>(null),
    didNavigate = useRef(false);
  const list = useId();
  const [shown, setShown] = useState(false),
    [term, setTerm] = useState(""),
    [kind, setKind] = useState<Kind>("all");
  const [active, setActive] = useState<string>(),
    [preview, setPreview] = useState(true);
  const [objects, setObjects] = useState<WorkspaceObject[]>([]),
    [error, setError] = useState("");
  const [offset, setOffset] = useState<number | null>(null),
    [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const searchTerm = term.trim();
  const needle = searchTerm.toLocaleLowerCase();
  const [fullText, setFullText] = useState<SearchResponse>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!shown || kind === "command") return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(
      () => {
        api
          .query({ titleContains: needle, ...(kind === "all" ? {} : { kind }) }, 25, page, abort.signal)
          .then((result) => {
            if (!abort.signal.aborted) {
              setObjects((prev) => (page ? [...prev, ...result.items] : result.items));
              setOffset(result.nextOffset);
              setLoading(false);
            }
          })
          .catch((e) => {
            if (!abort.signal.aborted) {
              setError(e.message);
              setLoading(false);
            }
          });
      },
      needle ? 100 : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [api, shown, needle, kind, page]);
  useEffect(() => {
    if (!shown || !searchTerm || kind === "command") return;
    const controller = new AbortController();
    setSearching(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      void api.search(searchTerm, 25, kind === "all" ? undefined : kind, controller.signal).then(result => {
        if (!controller.signal.aborted) setFullText(result);
      }).catch(() => {
        if (!controller.signal.aborted) setSearchError(true);
      }).finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, shown, searchTerm, kind, attempt]);

  function reset() {
    setActive(undefined);
    setPage(0);
    setObjects([]);
    setOffset(null);
    setError("");
    setFullText(undefined);
    setSearchError(false);
    setSearching(false);
  }
  function open() {
    if (disabled || dialog.current?.open) return;
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    didNavigate.current = false;
    reset();
    setTerm("");
    setKind("all");
    setShown(true);
    dialog.current?.showModal();
    input.current?.focus();
  }
  useEffect(() => {
    if (openRef) openRef.current = open;
    function shortcut(e: KeyboardEvent) {
      if (disabled || e.defaultPrevented || e.isComposing || e.repeat || document.querySelector("dialog[open]")) return;
      const modifier = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
      if (
        !modifier &&
        (e.key !== "/" ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          (e.target instanceof Element &&
            e.target.closest("input,textarea,select,[contenteditable=true],[role=textbox]")))
      )
        return;
      e.preventDefault();
      open();
    }
    document.addEventListener("keydown", shortcut);
    return () => {
      if (openRef) openRef.current = null;
      document.removeEventListener("keydown", shortcut);
    };
  }, [disabled, openRef]);
  useEffect(() => {
    function restoreSearch(event: PopStateEvent) {
      const saved = event.state?.klacSearch;
      if (saved?.workspaceId !== workspaceId || typeof saved.term !== "string" || !Object.hasOwn(kinds, saved.kind)) {
        dialog.current?.close();
        return;
      }
      reset();
      setTerm(saved.term);
      setKind(saved.kind);
      setActive(saved.active);
      setPreview(saved.preview);
      didNavigate.current = false;
      setShown(true);
      if (!dialog.current?.open) dialog.current?.showModal();
      input.current?.focus();
    }
    window.addEventListener("popstate", restoreSearch);
    return () => window.removeEventListener("popstate", restoreSearch);
  }, [workspaceId]);
  const unique = new Map<string, WorkspaceObject>();
  if (kind !== "command")
    for (const item of [...recent, ...objects]) {
      if (
        (kind === "all" || kind === (item.kind ?? "document")) &&
        item.title.toLocaleLowerCase().includes(needle) &&
        !unique.has(item.id)
      )
        unique.set(item.id, item);
    }
  const rows: Entry[] = [...unique.values()].map(item => {
    const source = { workspaceId: item.workspaceId, objectId: item.id };
    return {
      id: "object:" + item.id,
      label: item.title,
      item,
      sourceLink: needle ? sourceHref(source) : undefined,
      run: () => needle ? openSource(source) : openObject(item),
    };
  });
  const snippets: Entry[] = [];
  if (kind !== "command" && needle) {
    for (const match of fullText?.items ?? []) {
      if (match.kind === "title" && unique.has(match.source.objectId)) continue;
      const href = sourceHref(match.source);
      const entry = {
        id: href,
        label: match.title,
        match,
        sourceLink: href,
        run: () => openSource(match.source),
      };
      if (match.kind === "title" && match.title.toLocaleLowerCase().includes(needle)) rows.push(entry);
      else snippets.push(entry);
    }
  }
  rows.push(...snippets);
  if (kind === "command" || kind === "all")
    rows.push(
      ...commands.filter((c) =>
        [c.label, c.id, ...(c.keywords ?? [])].some((k) => k.toLocaleLowerCase().includes(needle)),
      ),
    );
  const current = Math.max(0, rows.findIndex(row => row.id === active)),
    selection = rows[current];
  const keywordOnly = fullText && !fullText.semanticAvailable;
  function choose(entry?: Entry) {
    if (!entry || disabled) return;
    if (entry.sourceLink) {
      history.replaceState({ ...history.state, klacSearch: { workspaceId, term, kind, active: entry.id, preview } }, "");
    }
    didNavigate.current = true;
    dialog.current?.close();
    entry.run();
  }
  function chooseInTab(entry: Entry) {
    const href = entry.sourceLink ?? (entry.item && "?" + new URLSearchParams({
      workspace: entry.item.workspaceId, object: entry.item.id,
    }));
    if (!href || disabled) return;
    didNavigate.current = true;
    dialog.current?.close();
    openInTab(href);
  }
  function move(delta: number) {
    if (!rows.length) return;
    const n = (current + delta + rows.length) % rows.length;
    setActive(rows[n].id);
    document.getElementById(list + n)?.scrollIntoView({ block: "nearest" });
  }
  return (
    <>
      <Button
        className="command-trigger"
        variant="ghost"
        aria-label="工作空間指令"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+K Meta+K /"
        disabled={disabled}
        onClick={open}
      >
        <Search size={18} aria-hidden="true" />
        <span>搜尋工作空間</span>
        <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
      </Button>
      {createPortal(
        <dialog
          ref={dialog}
          className="command-dialog"
          aria-label="工作空間指令"
          onClose={() => {
            // A queued close event can arrive after the dialog has reopened.
            if (dialog.current?.open) return;
            setShown(false);
            if (!didNavigate.current && history.state?.klacSearch) {
              const state = { ...history.state };
              delete state.klacSearch;
              history.replaceState(state, "");
            }
            if (!didNavigate.current && origin.current?.isConnected) origin.current.focus();
          }}
          onClick={(e) => {
            if (e.target !== e.currentTarget) return;
            const b = e.currentTarget.getBoundingClientRect();
            if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
              e.currentTarget.close();
          }}
        >
          <div className="command-search">
            <Search size={18} aria-hidden="true" />
            <input
              ref={input}
              role="combobox"
              aria-expanded={shown}
              aria-controls={list}
              aria-activedescendant={selection ? list + current : undefined}
              aria-label="搜尋指令"
              placeholder="搜尋標題、正文、檔案或指令…"
              value={term}
              onChange={(e) => {
                reset();
                setTerm(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                  e.preventDefault();
                  move(e.key === "ArrowDown" ? 1 : -1);
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  choose(selection);
                }
              }}
            />
            <Button variant="ghost" iconOnly aria-label="切換預覽" aria-pressed={preview} onClick={() => setPreview(!preview)}>
              <PanelRight size={18} aria-hidden="true" />
            </Button>
            <Button variant="ghost" iconOnly aria-label="關閉" onClick={() => dialog.current?.close()}>
              <X size={18} aria-hidden="true" />
            </Button>
          </div>
          <div className="command-filters">
            {Object.entries(kinds).map(([key, value]) => (
              <Button
                key={key}
                variant="ghost"
                aria-pressed={key === kind}
                onClick={() => {
                  reset();
                  setKind(key as Kind);
                  input.current?.focus();
                }}
              >
                {value}
              </Button>
            ))}
          </div>
          <div className="command-columns">
            <div className="command-scroll">
              {(!rows.length || searching || keywordOnly) && <div className="command-search-feedback" role="status">
                {!rows.length && <p>{loading || searching ? "搜尋中…" : "沒有符合的結果"}</p>}
                {searching && rows.length > 0 && <p>搜尋正文與檔案中…</p>}
                {keywordOnly && <p>語意搜尋暫時無法使用，仍可搜尋關鍵字。</p>}
              </div>}
              {searchError && <div className="command-search-feedback">
                <p role="alert">無法搜尋正文與檔案，仍可使用標題搜尋。</p>
                <Button onClick={() => setAttempt(value => value + 1)}>重試全文搜尋</Button>
              </div>}
              {error && !fullText && <p className="command-search-feedback" role="alert">{error}</p>}
              <ul role="listbox" id={list} aria-label="搜尋結果" className="command-results">
                {rows.map((row, i) => (
                  <li
                    id={list + i}
                    key={row.id}
                    role="option"
                    data-search-kind={row.match?.kind ?? (row.item ? "title" : undefined)}
                    data-search-source={row.sourceLink}
                    aria-selected={current === i}
                    onPointerMove={() => setActive(row.id)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={event => {
                      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) chooseInTab(row);
                      else choose(row);
                    }}
                    onAuxClick={event => {
                      if (event.button !== 1) return;
                      event.preventDefault();
                      chooseInTab(row);
                    }}
                  >
                    <EntryIcon api={api} entry={row} />
                    <div className="command-result-text">
                      <span>{row.label}</span>
                      {row.match && row.match.kind !== "title" && <small>
                        <span>{matchLabel(row.match)}</span><span>{row.match.text}</span>
                      </small>}
                    </div>
                  </li>
                ))}
              </ul>
              {kind !== "command" && offset != null && (
                <Button disabled={loading} onClick={() => setPage(offset)}>
                  更多物件
                </Button>
              )}
            </div>
            {preview && selection && (
              <aside className="command-preview" aria-label="物件預覽">
                {!selection.match && <div className="preview-paper">
                  <EntryIcon api={api} entry={selection} size={25} />
                </div>}
                <div className="command-preview-content">
                  <small>{selection.match ? matchLabel(selection.match) : kinds[selection.item?.kind ?? (selection.item ? "document" : "command")]}</small>
                  <h2>{selection.label}</h2>
                  {selection.match?.kind !== "title" && selection.match ? <p>{selection.match.text}</p>
                    : selection.item && <p>{selection.item.workspaceId}</p>}
                  <Button onClick={() => choose(selection)}>
                    {selection.match ? "開啟來源" : selection.item ? "開啟物件" : "執行指令"}
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </Button>
                </div>
              </aside>
            )}
          </div>
          <footer className="command-footer">
            <span>↑ ↓ 選擇</span>
            <span>↵ 確認</span>
            <span>Esc 關閉</span>
          </footer>
        </dialog>,
        document.body,
      )}
    </>
  );
}
