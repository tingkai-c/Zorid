import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { WorkspaceApi, WorkspaceObject } from "@klac/core";
import "./commands.css";

export interface WorkspaceCommand {
  id: string;
  label: string;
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
type Entry = { id: string; label: string; item?: WorkspaceObject; run: () => void };
const icons = {
  file: "M5 3h9l5 5v13H5z M14 3v6h5",
  search: "m21 21-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  document: "M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 16h6",
  collection: "M3 6h7l2 2h9v11H3z",
  view: "M3 5h18v14H3z M3 10h18 M9 10v9",
  command: "m6 6 6 6-6 6 M13 18h5",
  preview: "M3 5h18v14H3z M14 5v14",
  close: "m6 6 12 12 M18 6 6 18",
};
function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
export function CommandMenu({
  commands,
  disabled = false,
  api,
  recent = [],
  openObject,
  openRef,
}: {
  commands: WorkspaceCommand[];
  disabled?: boolean;
  api: WorkspaceApi;
  recent?: WorkspaceObject[];
  openObject: (item: WorkspaceObject) => void;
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
  const [active, setActive] = useState(0),
    [preview, setPreview] = useState(true);
  const [objects, setObjects] = useState<WorkspaceObject[]>([]),
    [error, setError] = useState("");
  const [offset, setOffset] = useState<number | null>(null),
    [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const needle = term.trim().toLocaleLowerCase();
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
  function reset() {
    setActive(0);
    setPage(0);
    setObjects([]);
    setOffset(null);
    setError("");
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
      if (e.defaultPrevented || e.isComposing || e.repeat || document.querySelector("dialog[open]")) return;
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
  const rows: Entry[] = [...unique.values()].map((item) => ({
    id: item.id,
    label: item.title,
    item,
    run: () => openObject(item),
  }));
  if (kind === "command" || kind === "all")
    rows.push(
      ...commands.filter((c) =>
        [c.label, c.id, ...(c.keywords ?? [])].some((k) => k.toLocaleLowerCase().includes(needle)),
      ),
    );
  const current = Math.min(active, Math.max(0, rows.length - 1)),
    selection = rows[current];
  function choose(entry?: Entry) {
    if (!entry || disabled) return;
    didNavigate.current = true;
    dialog.current?.close();
    entry.run();
  }
  function move(delta: number) {
    if (!rows.length) return;
    const n = (current + delta + rows.length) % rows.length;
    setActive(n);
    document.getElementById(list + n)?.scrollIntoView({ block: "nearest" });
  }
  return (
    <>
      <button
        className="command-trigger secondary"
        type="button"
        aria-label="工作空間指令"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={open}
      >
        <Icon name="search" />
        搜尋工作空間<kbd>⌘ K</kbd>
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="command-dialog"
          aria-label="工作空間指令"
          onClose={() => {
            setShown(false);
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
            <Icon name="search" />
            <input
              ref={input}
              role="combobox"
              aria-expanded={shown}
              aria-controls={list}
              aria-activedescendant={selection ? list + current : undefined}
              aria-label="搜尋指令"
              placeholder="搜尋物件或執行指令…"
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
            <button aria-label="切換預覽" aria-pressed={preview} onClick={() => setPreview(!preview)}>
              <Icon name="preview" />
            </button>
            <button aria-label="關閉" onClick={() => dialog.current?.close()}>
              <Icon name="close" />
            </button>
          </div>
          <div className="command-filters">
            {Object.entries(kinds).map(([key, value]) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === kind}
                onClick={() => {
                  reset();
                  setKind(key as Kind);
                  input.current?.focus();
                }}
              >
                {value}
              </button>
            ))}
          </div>
          <div className="command-columns">
            <div className="command-scroll">
              <ul role="listbox" id={list} aria-label="搜尋結果" className="command-results">
                {rows.map((row, i) => (
                  <li
                    id={list + i}
                    key={row.id}
                    role="option"
                    aria-selected={current === i}
                    onPointerMove={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(row)}
                  >
                    <Icon name={row.item?.kind ?? (row.item ? "document" : "command")} />
                    <span>{row.label}</span>
                  </li>
                ))}
              </ul>
              {!rows.length && <p role="status">{loading ? "搜尋中…" : "沒有符合的結果"}</p>}
              {error && <p role="alert">{error}</p>}
              {kind !== "command" && offset != null && (
                <button className="secondary" disabled={loading} onClick={() => setPage(offset)}>
                  更多物件
                </button>
              )}
            </div>
            {preview && selection && (
              <aside className="command-preview" aria-label="物件預覽">
                <div className="preview-paper">
                  <Icon name={selection.item?.kind ?? (selection.item ? "document" : "command")} />
                </div>
                <div>
                  <small>{kinds[selection.item?.kind ?? (selection.item ? "document" : "command")]}</small>
                  <h2>{selection.label}</h2>
                  {selection.item && <p>{selection.item.workspaceId}</p>}
                  <button type="button" onClick={() => choose(selection)}>
                    {selection.item ? "開啟物件" : "執行指令"} ↗
                  </button>
                </div>
              </aside>
            )}
          </div>
          <footer className="command-footer">
            <span>↑ ↓ 選擇</span>
            <span>↵ 開啟</span>
            <span>Esc 關閉</span>
          </footer>
        </dialog>,
        document.body,
      )}
    </>
  );
}
