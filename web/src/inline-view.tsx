import { workspaceApi } from "./workspace-session";
import { type KeyboardEvent, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { ArrowDownUp, ArrowUpRight, List, ListFilter, Plus, RefreshCw, Rows3, Search, SlidersHorizontal, Table2, X } from "lucide-react";
import { Button } from "./ui/button";
import { InlineNewRecord } from "./inline-new-record";
import { QueryEditor } from "./views";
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
  const [tools, setTools] = useState<"search" | "group" | "picker" | "settings" | "filter" | "sort" | null>(null);
  const [titleFilter, setTitleFilter] = useState("");
  const [groupBy, setGroupBy] = useState("");
  const settingsId = useId();
  const pickerId = useId();
  const searchId = useId();
  const groupId = useId();
  const queryId = useId();
  const panelId = useId();
  const settings = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const groupButton = useRef<HTMLButtonElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const sortButton = useRef<HTMLButtonElement>(null);
  const queryEditor = useRef<HTMLDivElement>(null);
  const pickerInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const groupInput = useRef<HTMLSelectElement>(null);
  const config = tools === "settings";
  const queryMode = tools === "filter" || tools === "sort" ? tools : null;
  const queryTrigger = queryMode === "filter" ? filterButton : sortButton;

  function closeTools(button: HTMLButtonElement | null) {
    setTools(null);
    button?.focus();
  }

  function dismissTools(event: KeyboardEvent<HTMLElement>, button: HTMLButtonElement | null) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    closeTools(button);
  }

  useEffect(() => {
    if (tools === "search") searchInput.current?.focus();
    if (tools === "group") groupInput.current?.focus();
    if (tools === "picker") pickerInput.current?.focus();
    if (tools === "filter" || tools === "sort") queryEditor.current?.focus();
  }, [tools]);

  useEffect(() => {
    if (!config) return;
    settings.current?.focus();
    const owner = settings.current?.ownerDocument;
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !settings.current?.contains(event.target) &&
        !settingsButton.current?.contains(event.target)
      )
        setTools((current) => current === "settings" ? null : current);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setTools(null);
      settingsButton.current?.focus();
    }
    owner?.addEventListener("pointerdown", outside);
    owner?.addEventListener("keydown", escape, true);
    return () => {
      owner?.removeEventListener("pointerdown", outside);
      owner?.removeEventListener("keydown", escape, true);
    };
  }, [config]);
  useEffect(() => {
    if (!queryMode) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !queryEditor.current?.contains(event.target) && !queryTrigger.current?.contains(event.target)) {
        setTools(current => current === queryMode ? null : current);
      }
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [queryMode, queryTrigger]);

  useLayoutEffect(() => {
    const panel = config ? settings.current : queryMode ? queryEditor.current : null;
    const toolbar = panel?.parentElement;
    if (!panel || !toolbar) return;
    const place = () => {
      const rect = toolbar.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const flip = below < panel.scrollHeight + 4 && above > below;
      panel.dataset.side = flip ? "above" : "below";
      panel.style.setProperty("--popover-space", Math.max(0, flip ? above : below) + "px");
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [config, queryMode]);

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
    pick = tools === "picker" || !mount.ids.length;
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
  const availableChoices = choices.filter((choice) => !mount.ids.includes(choice.id));
  const availableGroupFields = fields.filter(
    (field) => !field.multiple && field.valueType !== "reference" && view?.columns?.includes(field.id),
  );
  const activeGroup = availableGroupFields.some((field) => field.id === groupBy) ? groupBy : "";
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

  function viewActions(iconOnly: boolean) {
    if (!view) return null;
    return (
      <>
        <Button
          variant="ghost"
          iconOnly={iconOnly}
          aria-label="重新整理內嵌檢視"
          title="重新整理"
          onClick={() => setVersion((current) => current + 1)}
        >
          <RefreshCw aria-hidden="true" />
          {!iconOnly && "重新整理"}
        </Button>
        <Button
          variant="ghost"
          iconOnly={iconOnly}
          aria-label="開啟原始檢視"
          title="開啟原始檢視"
          onClick={() => openObject(view)}
        >
          <ArrowUpRight aria-hidden="true" />
          {!iconOnly && "開啟原始檢視"}
        </Button>
      </>
    );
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
              ref={pickerButton}
              aria-controls={pick ? pickerId : undefined}
              aria-expanded={pick}
              onClick={() => setTools(tools === "picker" ? null : "picker")}
            >
              <Plus aria-hidden="true" />
            </Button>
          </div>
        )}
        {view && (
          <div className="inline-view-actions">
            <Button
              ref={filterButton}
              variant="ghost"
              iconOnly
              aria-label="篩選檢視"
              aria-haspopup="dialog"
              title="篩選"
              aria-controls={queryMode === "filter" ? queryId : undefined}
              aria-expanded={queryMode === "filter"}
              data-filter-active={Boolean(view.query.filters?.length) || undefined}
              onClick={() => setTools(queryMode === "filter" ? null : "filter")}
            >
              <ListFilter aria-hidden="true" />
            </Button>
            <Button
              ref={sortButton}
              variant="ghost"
              iconOnly
              aria-label="排序檢視"
              aria-haspopup="dialog"
              title="排序"
              aria-controls={queryMode === "sort" ? queryId : undefined}
              aria-expanded={queryMode === "sort"}
              data-filter-active={Boolean(view.query.sort?.length) || undefined}
              onClick={() => setTools(queryMode === "sort" ? null : "sort")}
            >
              <ArrowDownUp aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              iconOnly
              aria-label="搜尋檢視資料列"
              title="搜尋資料列"
              ref={searchButton}
              aria-controls={tools === "search" ? searchId : undefined}
              aria-expanded={tools === "search"}
              data-filter-active={Boolean(titleFilter) || undefined}
              onClick={() => setTools(tools === "search" ? null : "search")}
            >
              <Search aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              iconOnly
              aria-label="檢視分組"
              title="依欄位分組"
              ref={groupButton}
              aria-controls={tools === "group" ? groupId : undefined}
              aria-expanded={tools === "group"}
              data-filter-active={Boolean(activeGroup) || undefined}
              onClick={() => setTools(tools === "group" ? null : "group")}
            >
              <Rows3 aria-hidden="true" />
            </Button>
            <div className="inline-view-secondary">{viewActions(true)}</div>
            <Button
              variant="ghost"
              iconOnly
              ref={settingsButton}
              data-block-config-key={mount.key}
              aria-label="內嵌檢視設定"
              title="內嵌檢視設定"
              aria-controls={config ? settingsId : undefined}
              aria-expanded={config}
              onClick={() => setTools(config ? null : "settings")}
            >
              <SlidersHorizontal aria-hidden="true" />
            </Button>
            <InlineNewRecord
              key={view.id}
              api={api}
              view={view}
              fields={fields}
              onCreated={() => setVersion((current) => current + 1)}
            />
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
            <div className="inline-settings-view-actions">{viewActions(false)}</div>
            <div data-inline-actions-for={mount.key}>
              <InlineBlockTools nodeKey={mount.key} />
            </div>
            <Button
              className="inline-settings-done"
              variant="ghost"
              onClick={() => closeTools(settingsButton.current)}
            >
              完成
            </Button>
          </div>
        )}
      {view && queryMode && (
        <div
          id={queryId}
          ref={queryEditor}
          className="inline-view-query"
          role="dialog"
          aria-label={queryMode === "filter" ? "篩選檢視" : "排序檢視"}
          tabIndex={-1}
          onKeyDown={(event) => dismissTools(event, queryTrigger.current)}
        >
          <QueryEditor
            key={view.id + queryMode}
            api={api}
            fields={fields}
            mode={queryMode}
            saved={view}
            open={openObject}
            update={(updated) => {
              setViews((current) => current.map((candidate) => candidate.id === updated.id ? updated : candidate));
              setVersion((current) => current + 1);
              closeTools(queryTrigger.current);
            }}
          />
        </div>
      )}
      </div>
      {pick && (
        <div
          id={pickerId}
          className="inline-view-picker"
          onKeyDown={(event) => {
            if (mount.ids.length) dismissTools(event, pickerButton.current);
          }}
        >
          <label>
            尋找已儲存的檢視
            <input
              ref={pickerInput}
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          <div className="inline-view-choices">
            {availableChoices.map((choice) => (
              <Button
                key={choice.id}
                variant="ghost"
                onClick={() => {
                  change((ids) => (ids.includes(choice.id) ? ids : [...ids, choice.id]));
                  selectView(choice.id);
                  closeTools(pickerButton.current);
                }}
              >
                {choice.title}
              </Button>
            ))}
            {!availableChoices.length && <span>沒有可加入的檢視</span>}
          </div>
          {(offset > 0 || next != null || view) && (
            <div className="inline-view-picker-actions">
              {offset > 0 && (
                <Button variant="ghost" onClick={() => setOffset(Math.max(0, offset - 25))}>
                  上一頁
                </Button>
              )}
              {next != null && (
                <Button variant="ghost" onClick={() => setOffset(next)}>下一頁</Button>
              )}
              {view && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    change((ids) => ids.filter((id) => id !== view.id));
                    closeTools(pickerButton.current);
                  }}
                >
                  移除目前分頁
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {tools === "search" && (
        <div
          className="inline-view-filter"
          onKeyDown={(event) => dismissTools(event, searchButton.current)}
        >
          <Search aria-hidden="true" />
          <input
            id={searchId}
            ref={searchInput}
            type="search"
            aria-label="搜尋資料列"
            placeholder="搜尋資料列"
            value={titleFilter}
            onChange={(e) => setTitleFilter(e.target.value)}
          />
          {titleFilter && (
            <Button variant="ghost" iconOnly aria-label="清除搜尋" onClick={() => {
              setTitleFilter("");
              searchInput.current?.focus();
            }}>
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      {tools === "group" && (
        <label
          className="inline-view-group-field"
          onKeyDown={(event) => dismissTools(event, groupButton.current)}
        >
          本頁依欄位分組
          <select id={groupId} ref={groupInput} value={activeGroup} onChange={(e) => setGroupBy(e.target.value)}>
            <option value="">不分組</option>
            {availableGroupFields.map((field) => (
              <option key={field.id} value={field.id}>
                {field.name}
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
            groupBy={activeGroup}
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
          <InlineNewRecord
            key={`footer-${view.id}`}
            placement="footer"
            api={api}
            view={view}
            fields={fields}
            onCreated={() => setVersion((current) => current + 1)}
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
