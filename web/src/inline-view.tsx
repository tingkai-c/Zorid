import { workspaceApi } from "./workspace-session";
import { type KeyboardEvent, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { $getNodeByKey } from "lexical";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getBlockId } from "@zorid/core/body";
import { $isInlineViewNode, InlineViewNode } from "@zorid/core/inline-view";
import {
  type Session,
  type WorkspaceApi,
  type WorkspaceObject,
  type SavedView,
  type PropertyDefinition,
} from "@zorid/core";
import { ArrowUpRight, List, Plus, RefreshCw, Rows3, Search, SlidersHorizontal, Table2 } from "lucide-react";
import { Button } from "./ui/button";
import { Results } from "./results";
import { OpenInlineObjectContext } from "./inline-object-navigation";
import "./inline-view.css";
import { InlineBlockTools } from "./editor/block-tools";

interface Mount {
  key: string;
  blockId: string | null;
  host: HTMLElement;
  ids: string[];
}
function openObject(item: WorkspaceObject) {
  const url = new URL(location.href);
  url.search = new URLSearchParams({ workspace: item.workspaceId, object: item.id }).toString();
  history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
function InlineView({
  mount,
  api,
  workspaceId,
  change,
}: {
  mount: Mount;
  api: WorkspaceApi;
  workspaceId: string;
  change: (action: (ids: string[]) => string[]) => void;
}) {
  const openRow = useContext(OpenInlineObjectContext);
  const [selected, setSelected] = useState("");
  const selectionKey = mount.blockId ? `zorid.inline-view.${workspaceId}.${mount.blockId}` : null;
  useEffect(() => {
    if (!selectionKey) return;
    try {
      const saved = sessionStorage.getItem(selectionKey);
      if (saved) setSelected(saved);
    } catch { /* Keep local selection available when storage is disabled. */ }
  }, [selectionKey]);

  function selectView(id: string) {
    setSelected(id);
    if (!selectionKey) return;
    try {
      sessionStorage.setItem(selectionKey, id);
    } catch { /* Keep local selection available when storage is disabled. */ }
  }
  const [tools, setTools] = useState<"search" | "group" | null>(null);
  const [titleFilter, setTitleFilter] = useState("");
  const [groupBy, setGroupBy] = useState("");
  const [picker, setPicker] = useState(false);
  const [config, setConfig] = useState(false);
  const settingsId = useId();
  const panelId = useId();
  const settings = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  function closeSettings() {
    setConfig(false);
    settingsButton.current?.focus();
  }
  useEffect(() => {
    if (!config) return;
    settings.current?.focus();
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !settings.current?.contains(event.target) &&
        !settingsButton.current?.contains(event.target)
      )
        setConfig(false);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setConfig(false);
      settingsButton.current?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [config]);
  const [pagerHost, setPagerHost] = useState<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [choices, setChoices] = useState<WorkspaceObject[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [views, setViews] = useState<SavedView[]>([]);
  const [fields, setFields] = useState<PropertyDefinition[]>([]);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const ids = JSON.stringify(mount.ids),
    pick = picker || !mount.ids.length;
  useEffect(() => {
    const c = new AbortController();
    setError("");
    Promise.all([
      Promise.all((JSON.parse(ids) as string[]).map((id) => api.view(id, c.signal))),
      api.fields(c.signal),
    ])
      .then(([list, catalog]) => {
        if (!c.signal.aborted) {
          setViews(list);
          setFields(catalog.items);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [api, ids, version]);
  useEffect(() => {
    if (!pick) return;
    const c = new AbortController();
    api
      .query({ kind: "view", titleContains: query }, 25, offset, c.signal)
      .then((page) => {
        if (!c.signal.aborted) {
          setChoices(page.items);
          setNext(page.nextOffset);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [api, pick, query, offset]);
  const view = views.find((v) => v.id === selected) || views[0];
  const tabId = (id: string) => `${panelId}-${id}`;

  function switchTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft":
        nextIndex = (index - 1 + views.length) % views.length;
        break;
      case "ArrowRight":
        nextIndex = (index + 1) % views.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = views.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextView = views[nextIndex];
    selectView(nextView.id);
    event.currentTarget.ownerDocument.getElementById(tabId(nextView.id))?.focus();
  }

  return (
    <section contentEditable={false} className="inline-database" aria-label="內嵌檢視">
      <div className="inline-view-tools">
        {views.length > 0 && (
          <div className="inline-view-switcher">
            <div role="tablist" aria-label="檢視分頁">
              {views.map((v, index) => (
                <Button
                  key={v.id}
                  id={tabId(v.id)}
                  variant="ghost"
                  role="tab"
                  title={v.title}
                  aria-selected={v.id === view?.id}
                  aria-controls={panelId}
                  tabIndex={v.id === view?.id ? 0 : -1}
                  onKeyDown={(event) => switchTab(event, index)}
                  onClick={() => selectView(v.id)}
                >
                  {v.layout === "list" ? <List aria-hidden="true" /> : <Table2 aria-hidden="true" />}
                  <span>{v.title}</span>
                </Button>
              ))}
            </div>
            <Button
              variant="ghost"
              iconOnly
              aria-label="加入檢視分頁"
              title="加入檢視分頁"
              aria-expanded={pick}
              onClick={() => setPicker(!picker)}
            >
              <Plus aria-hidden="true" />
            </Button>
          </div>
        )}
        {view && (
          <div className="inline-view-actions">
            <Button
              variant="ghost"
              iconOnly
              aria-label="搜尋檢視資料列"
              title="搜尋資料列"
              aria-pressed={tools === "search"}
              onClick={() => setTools(tools === "search" ? null : "search")}
            >
              <Search aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              iconOnly
              aria-label="檢視分組"
              title="依欄位分組"
              aria-pressed={tools === "group"}
              onClick={() => setTools(tools === "group" ? null : "group")}
            >
              <Rows3 aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              iconOnly
              aria-label="重新整理內嵌檢視"
              title="重新整理"
              onClick={() => setVersion((v) => v + 1)}
            >
              <RefreshCw aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              iconOnly
              aria-label="開啟原始檢視"
              title="開啟原始檢視"
              onClick={() => openObject(view)}
            >
              <ArrowUpRight aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              iconOnly
              ref={settingsButton}
              data-block-config-key={mount.key}
              aria-label="內嵌檢視設定"
              title="內嵌檢視設定"
              aria-controls={config ? settingsId : undefined}
              aria-expanded={config}
              onClick={() => setConfig(!config)}
            >
              <SlidersHorizontal aria-hidden="true" />
            </Button>
          </div>
        )}
        {config && (
          <div
            id={settingsId}
            ref={settings}
            className="inline-settings"
            role="group"
            aria-label="內嵌檢視設定"
            tabIndex={-1}
          >
            <div className="inline-settings-heading">內嵌檢視設定</div>
            <div ref={setPagerHost} />
            <div data-inline-actions-for={mount.key}>
              <InlineBlockTools nodeKey={mount.key} />
            </div>
            <Button className="inline-settings-done" variant="ghost" onClick={closeSettings}>
              完成
            </Button>
          </div>
        )}
      </div>
      {pick && (
        <div className="inline-view-picker">
          <label>
            尋找已儲存的檢視
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          {choices
            .filter((v) => !mount.ids.includes(v.id))
            .map((v) => (
              <Button
                key={v.id}
                variant="ghost"
                onClick={() => {
                  change((ids) => (ids.includes(v.id) ? ids : [...ids, v.id]));
                  selectView(v.id);
                  setPicker(false);
                }}
              >
                {v.title}
              </Button>
            ))}
          {!choices.length && <span>沒有符合的檢視</span>}
          {offset > 0 && <Button variant="ghost" onClick={() => setOffset(Math.max(0, offset - 25))}>上一頁</Button>}
          {next != null && <Button variant="ghost" onClick={() => setOffset(next)}>下一頁</Button>}
          {view && (
            <Button
              variant="ghost"
              onClick={() => {
                change((ids) => ids.filter((id) => id !== view.id));
                setPicker(false);
              }}
            >
              移除目前分頁
            </Button>
          )}
        </div>
      )}
      {tools === "search" && (
        <label>
          搜尋資料列
          <input type="search" value={titleFilter} onChange={(e) => setTitleFilter(e.target.value)} />
        </label>
      )}
      {tools === "group" && (
        <label>
          本頁依欄位分組
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            <option value="">不分組</option>
            {fields
              .filter((f) => !f.multiple && f.valueType !== "reference" && view?.columns?.includes(f.id))
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {view && (
        <div id={panelId} role="tabpanel" aria-labelledby={tabId(view.id)}>
          <Results
            compact
            pagerHost={pagerHost}
            titleFilter={titleFilter}
            groupBy={view.columns?.includes(groupBy) ? groupBy : ""}
            key={view.id + titleFilter}
            name={view.title}
            fields={fields}
            viewId={view.id}
            criteria={view.query}
            columns={view.columns}
            layout={view.layout}
            api={api}
            open={openObject}
            openRow={openRow ?? undefined}
            refresh={version}
          />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function InlineViewDecorators({ session }: { session: Session }) {
  const [editor] = useLexicalComposerContext();
  const api = useMemo(() => workspaceApi(session), [session]);
  const [mounts, setMounts] = useState<Map<string, Mount>>(() => new Map());
  useEffect(
    () =>
      editor.registerMutationListener(
        InlineViewNode,
        (changes) => {
          const updated = new Map<string, Mount | null>();
          editor.getEditorState().read(() => {
            for (const [key, mutation] of changes) {
              const node = $getNodeByKey(key),
                host = editor.getElementByKey(key);
              updated.set(
                key,
                mutation !== "destroyed" && $isInlineViewNode(node) && host
                  ? { key, blockId: $getBlockId(node), host, ids: node.getViews() }
                  : null,
              );
            }
          });
          setMounts((old) => {
            const next = new Map(old);
            for (const [key, m] of updated) {
              if (m) next.set(key, m);
              else next.delete(key);
            }
            return next;
          });
        },
        { skipInitialization: false },
      ),
    [editor],
  );
  return (
    <>
      {[...mounts.values()].map((m) =>
        createPortal(
          <InlineView
            mount={m}
            api={api}
            workspaceId={session.workspaceId}
            change={(action) =>
              editor.update(() => {
                const node = $getNodeByKey(m.key);
                if ($isInlineViewNode(node)) node.setViews(action(node.getViews()));
              })
            }
          />,
          m.host,
          m.key,
        ),
      )}
    </>
  );
}
