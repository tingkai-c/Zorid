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
  type ObjectPage,
} from "@zorid/core";
import { ArrowDownUp, ArrowUpRight, Database, Link2, List, ListFilter, Plus, RefreshCw, Rows3, Search, SlidersHorizontal, Table2, X } from "lucide-react";
import { Button } from "./ui/button";
import { InlineNewRecord } from "./inline-new-record";
import { InlineViewSettings } from "./inline-view-settings";
import { useAction } from "./fields";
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

const sourcePageSize = 25;

function SourceChoices({ api, kind, query, omit, showHeading, busy, choose }: {
  api: WorkspaceApi;
  kind: "collection" | "view";
  query: string;
  omit: string[];
  showHeading: boolean;
  busy: boolean;
  choose: (choice: WorkspaceObject) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<ObjectPage | null>(null);
  const [error, setError] = useState(false);
  const collection = kind === "collection";
  const label = collection ? "資料集合" : "已儲存的檢視";
  const Icon = collection ? Database : Table2;

  useEffect(() => {
    const controller = new AbortController();
    api.query({ kind, titleContains: query }, sourcePageSize, offset, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPage(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [api, kind, offset, query]);

  function changePage(nextOffset: number) {
    setPage(null);
    setError(false);
    setOffset(nextOffset);
  }

  const choices = page?.items.filter((choice) => !omit.includes(choice.id));
  const next = page?.nextOffset;
  return (
    <div className="inline-view-source-group" role="group" aria-label={label}>
      {showHeading && <div className="inline-view-source-heading">{label}</div>}
      <div className="inline-view-choices">
        {choices?.map((choice) => (
          <Button key={choice.id} variant="ghost" disabled={busy} onClick={() => choose(choice)}>
            <Icon aria-hidden="true" />
            {choice.title}
          </Button>
        ))}
        {!page && !error && <span role="status">載入中…</span>}
        {error && <p role="alert">無法載入{label}，請重新開啟搜尋。</p>}
        {choices?.length === 0 && <span>{collection ? "沒有符合的資料集合" : "沒有可加入的檢視"}</span>}
      </div>
      {(offset > 0 || next != null) && (
        <div className="inline-view-picker-actions">
          {offset > 0 && (
            <Button variant="ghost" disabled={busy || (!page && !error)} onClick={() => changePage(Math.max(0, offset - sourcePageSize))}>
              上一頁
            </Button>
          )}
          {next != null && (
            <Button variant="ghost" disabled={busy} onClick={() => changePage(next)}>下一頁</Button>
          )}
        </div>
      )}
    </div>
  );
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
  const unconfigured = mount.ids.length === 0;
  const [databaseTitle, setDatabaseTitle] = useState("");
  const [savingSource, setSavingSource] = useState<"database" | "collection" | null>(null);
  const creating = savingSource !== null;
  const [createError, setCreateError] = useState("");
  const [linkError, setLinkError] = useState("");
  const creationKeys = useRef(new Map<string, string>());
  const createPending = useRef(false);
  const setupPickerButton = useRef<HTMLButtonElement>(null);
  const focusView = useRef("");
  const [titleFilter, setTitleFilter] = useState("");
  const groupAction = useAction();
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
  const [settingsEntry, setSettingsEntry] = useState<"properties">();
  const propertyTrigger = useRef<HTMLButtonElement | null>(null);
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
  const [loadedViews, setViews] = useState<SavedView[]>([]);
  const [fields, setFields] = useState<PropertyDefinition[]>([]);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const ids = JSON.stringify(mount.ids);
  const pick = tools === "picker";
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
  const views = loadedViews.filter((candidate) => mount.ids.includes(candidate.id));
  const view = views.find((v) => v.id === selected) || views[0];
  const availableGroupFields = fields.filter(
    (field) => !field.multiple && field.valueType !== "reference",
  );
  const activeGroup = view?.groupBy ?? "";
  const tabId = (id: string) => `${panelId}-${id}`;

  useLayoutEffect(() => {
    if (!view || view.id !== focusView.current) return;
    focusView.current = "";
    const owner = mount.host.ownerDocument;
    if (owner.activeElement === owner.body || mount.host.contains(owner.activeElement)) {
      owner.getElementById(`${panelId}-${view.id}`)?.focus();
    }
  }, [mount.host, panelId, view]);

  async function saveSource(
    kind: "database" | "collection",
    payload: readonly unknown[],
    save: (key: string) => Promise<SavedView>,
  ) {
    if (createPending.current) return;
    const request = JSON.stringify([kind, ...payload]);
    const key = creationKeys.current.get(request) ?? crypto.randomUUID();
    creationKeys.current.set(request, key);
    createPending.current = true;
    setSavingSource(kind);
    setCreateError("");
    setLinkError("");
    try {
      const created = await save(key);
      focusView.current = created.id;
      setViews((current) => [...current.filter((candidate) => candidate.id !== created.id), created]);
      change((current) => current.includes(created.id) ? current : [...current, created.id]);
      selectView(created.id);
      setTools(null);
      setDatabaseTitle("");
      creationKeys.current.clear();
    } catch {
      if (kind === "database") setCreateError("無法建立資料庫，請再試一次。");
      else setLinkError("無法連結資料集合，請重新選取該集合。");
    } finally {
      setSavingSource(null);
      createPending.current = false;
    }
  }

  function createDatabase() {
    const title = databaseTitle.trim() || "新資料庫";
    return saveSource("database", [title], (key) => api.createDatabase(title, key));
  }

  function linkCollection(collection: WorkspaceObject) {
    const columns = collection.columns ?? [];
    return saveSource("collection", [collection.id, collection.title, columns], (key) =>
      api.createView(collection.title, { collectionId: collection.id }, "table", key, columns),
    );
  }

  function linkSavedView(choice: WorkspaceObject) {
    if (createPending.current) return;
    if (unconfigured) focusView.current = choice.id;
    change((current) => current.includes(choice.id) ? current : [...current, choice.id]);
    selectView(choice.id);
    closeTools(pickerButton.current);
  }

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

  function updateView(updated: SavedView) {
    setViews((current) => current.map((candidate) => candidate.id === updated.id ? updated : candidate));
    setVersion((current) => current + 1);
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
      {unconfigured && (
        <div className="inline-view-setup" aria-label="設定資料來源" role="group">
          <form onSubmit={(event) => {
            event.preventDefault();
            void createDatabase();
          }}>
            <label>
              資料庫名稱
              <input
                placeholder="新資料庫"
                value={databaseTitle}
                readOnly={creating}
                onChange={(event) => {
                  setDatabaseTitle(event.target.value);
                  setCreateError("");
                }}
              />
            </label>
            <Button variant="ghost" type="submit" aria-disabled={creating}>
              <Database aria-hidden="true" />
              新增空白資料來源
            </Button>
            {savingSource === "database" && <span role="status">正在建立資料庫…</span>}
            {createError && <span role="alert">{createError}</span>}
          </form>
          <Button
            variant="ghost"
            ref={setupPickerButton}
            disabled={creating}
            aria-controls={pick ? pickerId : undefined}
            aria-expanded={pick}
            onClick={() => {
              setLinkError("");
              setTools(pick ? null : "picker");
            }}
          >
            <Link2 aria-hidden="true" />
            連結現有資料來源
          </Button>
        </div>
      )}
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
              aria-haspopup="dialog"
              title="內嵌檢視設定"
              aria-controls={config ? settingsId : undefined}
              aria-expanded={config}
              onClick={() => { setSettingsEntry(undefined); setTools(config ? null : "settings"); }}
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
        {view && config && (
          <InlineViewSettings
            key={view.id}
            id={settingsId}
            panel={settings}
            initialSection={settingsEntry}
            trigger={settingsEntry ? propertyTrigger : settingsButton}
            view={view}
            fields={fields}
            api={api}
            openObject={openObject}
            onUpdate={updateView}
            onClose={() => setTools((current) => current === "settings" ? null : current)}
            group={activeGroup}
            groupFields={availableGroupFields}
            onFieldCreated={(field) => setFields((current) => current.some(({ id }) => id === field.id)
              ? current : [...current, field])}
            more={
              <>
                <div ref={setPagerHost} />
                <div className="inline-settings-view-actions">{viewActions(false)}</div>
                <div data-inline-actions-for={mount.key}>
                  <InlineBlockTools nodeKey={mount.key} />
                </div>
              </>
            }
          />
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
              updateView(updated);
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
            if (createPending.current) return;
            dismissTools(event, unconfigured ? setupPickerButton.current : pickerButton.current);
          }}
        >
          <label>
            {unconfigured ? "尋找現有資料來源" : "尋找已儲存的檢視"}
            <input
              ref={pickerInput}
              type="search"
              value={query}
              readOnly={creating}
              onChange={(e) => {
                setQuery(e.target.value);
                setLinkError("");
              }}
            />
          </label>
          {savingSource === "collection" && <span role="status">正在連結資料集合…</span>}
          {linkError && <p role="alert">{linkError}</p>}
          {unconfigured && (
            <SourceChoices
              key={`collection:${query}`}
              api={api}
              kind="collection"
              query={query}
              omit={mount.ids}
              showHeading
              busy={creating}
              choose={linkCollection}
            />
          )}
          <SourceChoices
            key={`view:${query}`}
            api={api}
            kind="view"
            query={query}
            omit={mount.ids}
            showHeading={unconfigured}
            busy={creating}
            choose={linkSavedView}
          />
          {view && (
            <div className="inline-view-picker-actions">
              <Button
                variant="ghost"
                onClick={() => {
                  change((ids) => ids.filter((id) => id !== view.id));
                  closeTools(pickerButton.current);
                }}
              >
                移除目前分頁
              </Button>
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
          <select id={groupId} ref={groupInput} value={activeGroup} disabled={groupAction.busy} onChange={(event) => {
            if (!view) return;
            const groupBy = event.target.value || null;
            void groupAction.run(async () => {
              const key = groupAction.key([view.id, view.version, groupBy]);
              updateView(await api.updateView(view.id, view.title, view.query, view.layout, view.version, key, view.columns, groupBy));
            });
          }}>
            <option value="">不分組</option>
            {availableGroupFields.map((field) => (
              <option key={field.id} value={field.id}>
                {field.name}
              </option>
            ))}
          </select>
          {groupAction.feedback}
        </label>
      )}
      {view && (
        <div id={panelId} role="tabpanel" aria-labelledby={tabId(view.id)}>
          <Results
            compact
            addProperty={trigger => {
              propertyTrigger.current = trigger;
              setSettingsEntry("properties");
              setTools("settings");
            }}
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
