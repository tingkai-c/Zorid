import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ApiError,
  objectApi,
  operationKey,
  type PropertyDefinition,
  type Session,
  type WorkspaceObject,
} from "@klac/core";
import { FieldCatalog, ObjectFields } from "./fields";
import { Collection } from "./collection";
import { Results } from "./results";
import { QueryEditor, ViewPanel } from "./views";
import { CommandMenu } from "./commands";
import { ObjectEditor } from "./editor/ObjectEditor";
import { accessDenied, cachedFields, cachedObject, cacheObject, forgetSession, rememberSession, restoreSession } from "./sync/offline";
import { startPropertySync } from "./sync/property-queue";
import { registerOfflineShell } from "./sync/shell";
import { Icon, WorkspaceShell } from "./workspace-shell";
import { ObjectLinks } from "./object-links";
import "./style.css";
import "./shell.css";

const query = () => new URLSearchParams(window.location.search);

function setLocation(workspaceId: string, objectId?: string, mode: Mode = "browse", push = false) {
  const url = new URL(window.location.href);
  url.searchParams.set("workspace", workspaceId);
  if (objectId) url.searchParams.set("object", objectId);
  else url.searchParams.delete("object");
  if (!objectId && mode !== "browse") url.searchParams.set("section", mode);
  else url.searchParams.delete("section");
  if (url.href === window.location.href) return;
  if (push) history.pushState(null, "", url);
  else history.replaceState(null, "", url);
}

function Connect({ onConnect }: { onConnect: (session: Session) => void }) {
  const [workspaceId, setWorkspace] = useState(query().get("workspace") ?? "");
  const [token, setToken] = useState("");
  return (
    <section className="sheet">
      <p className="brand" lang="en">Klac</p>
      <h1>開啟工作空間</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (workspaceId.trim() && token.trim())
            onConnect({ workspaceId: workspaceId.trim(), token: token.trim() });
        }}
      >
        <label>
          Workspace ID
          <input
            required
            name="workspace"
            autoCapitalize="none"
            spellCheck={false}
            value={workspaceId}
            onChange={(e) => setWorkspace(e.target.value)}
          />
        </label>
        <label>
          存取權杖
          <input
            required
            name="token"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <p className="hint">權杖保留在目前的分頁，離開工作空間時清除。</p>
        <button type="submit" disabled={!workspaceId.trim() || !token.trim()}>
          進入工作空間
        </button>
      </form>
    </section>
  );
}

const destinations = {
  browse: ["所有物件", "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z"],
  create: ["新增物件", "M12 4v16 M4 12h16"],
  open: ["依 ID 開啟", "M14 3h7v7 M21 3l-11 11 M17 13v7H4V7h7"],
  fields: ["欄位目錄", "M4 6h16 M4 12h16 M4 18h16 M8 4v4 M16 10v4 M10 16v4"],
  collection: ["新增集合", "M3 6h7l2 2h9v11H3z M8 13h8 M12 10v6"],
  query: ["查詢與檢視", "M4 5h16l-6 7v6l-4 2v-8z"],
};
type Mode = keyof typeof destinations;
function readMode(): Mode {
  if (query().get("object")) return "open";
  const section = query().get("section");
  return section && Object.hasOwn(destinations, section) ? (section as Mode) : "browse";
}
function readRecent(workspaceId: string): WorkspaceObject[] {
  try {
    const items: WorkspaceObject[] = JSON.parse(sessionStorage.getItem("klac.recent." + workspaceId) ?? "[]");
    if (Array.isArray(items)) return items.filter(item => item?.workspaceId === workspaceId);
  } catch { /* Recent navigation is optional when browser storage is unavailable. */ }
  return [];
}

function Workspace({ session, leave }: { session: Session; leave: () => void }) {
  const api = useMemo(() => objectApi(session), [session]);
  useEffect(() => startPropertySync(session), [session]);
  const [fields, setFields] = useState<PropertyDefinition[]>([]);
  const [fieldError, setFieldError] = useState("");
  const [objects, setObjects] = useState<WorkspaceObject[]>();
  const [recent, setRecent] = useState(() => readRecent(session.workspaceId));
  const [listingVersion, setListingVersion] = useState(0);
  const refreshFields = useCallback(async () => {
    setFields((await cachedFields(session)).items);
    setFieldError("");
  }, [session]);
  useEffect(() => {
    void refreshFields().catch((error) => setFieldError(error.message));
  }, [refreshFields]);
  useEffect(() => {
    const controller = new AbortController();
    void api.query({}, 50, 0, controller.signal).then(page => {
      if (!controller.signal.aborted) setObjects(page.items);
    }).catch(() => {
      if (!controller.signal.aborted) setObjects(current => current ?? []);
    });
    return () => controller.abort();
  }, [api, listingVersion]);
  useEffect(() => {
    try {
      sessionStorage.setItem("klac.recent." + session.workspaceId, JSON.stringify(recent));
    } catch { /* The in-memory list is still available. */ }
  }, [recent, session.workspaceId]);

  const [mode, setMode] = useState<Mode>(readMode);
  const [item, setItem] = useState<WorkspaceObject>();
  const [lookup, setLookup] = useState(query().get("object") ?? "");
  const [newTitle, setNewTitle] = useState("");
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(Boolean(query().get("object")));
  const [savingTitle, setSavingTitle] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const keys = useRef(operationKey());
  const navigation = useRef(0);
  const [navigationKey, setNavigationKey] = useState(0);
  const routeLoad = useRef<AbortController>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [mode, item?.id, navigationKey]);

  const recordRecent = useCallback((result: WorkspaceObject) => {
    const { id, title, kind, workspaceId, version } = result;
    setRecent(current => [
      { id, title, kind, workspaceId, version },
      ...current.filter(entry => entry.id !== id),
    ].slice(0, 12));
  }, []);

  const showObject = useCallback((result: WorkspaceObject, push = true) => {
    setItem(result);
    setMode("open");
    setLookup(result.id);
    recordRecent(result);
    setLocation(session.workspaceId, result.id, "open", push);
  }, [recordRecent, session.workspaceId]);

  function showError(reason: unknown) {
    setError(reason instanceof ApiError ? reason.message : "無法連線至 API。請檢查網路連線後重試。");
  }

  function clearPage(next: Mode, closeDrawer = true) {
    routeLoad.current?.abort();
    navigation.current++;
    if (closeDrawer) setNavigationKey(current => current + 1);
    setMode(next);
    setItem(undefined);
    setLookup("");
    setNewTitle("");
    setDraft(undefined);
    setMessage("");
    setError("");
    setBusy(false);
    setSavingTitle(false);
    setConflict(false);
    keys.current = operationKey();
  }

  useEffect(() => {
    function restore(closeDrawer: boolean) {
      if (query().get("workspace") !== session.workspaceId) return;
      clearPage(readMode(), closeDrawer);
      const id = query().get("object");
      if (!id) return;
      setLookup(id);
      setBusy(true);
      const controller = new AbortController();
      routeLoad.current = controller;
      void cachedObject(session, id, controller.signal)
        .then(result => {
          if (!controller.signal.aborted) showObject(result, false);
        })
        .catch(reason => {
          if (!controller.signal.aborted) showError(reason);
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }
    const onPopState = () => restore(true);
    if (query().get("object")) restore(false);
    window.addEventListener("popstate", onPopState);
    return () => {
      routeLoad.current?.abort();
      navigation.current++;
      window.removeEventListener("popstate", onPopState);
    };
  }, [session, showObject]);

  function changeMode(next: Mode) {
    void refreshFields().catch(reason => setFieldError(reason.message));
    clearPage(next);
    setLocation(session.workspaceId, undefined, next, true);
  }

  async function submit() {
    if (busy) return;
    const requestedAt = navigation.current;
    const title = newTitle.trim();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      let result: WorkspaceObject;
      let notice = "";
      if (mode === "collection") {
        result = await api.createCollection(title, keys.current(["collection", title]));
        notice = "已建立集合。";
      } else if (mode === "create") {
        result = await api.create(title, keys.current(["create", title]));
        notice = "已建立物件。";
      } else {
        result = await cachedObject(session, lookup.trim());
      }
      if (requestedAt !== navigation.current) return;
      showObject(result);
      setMessage(notice);
      if (notice) {
        void cacheObject(session, result).catch(() => {});
        setListingVersion(current => current + 1);
      }
    } catch (reason) {
      if (requestedAt === navigation.current) showError(reason);
    } finally {
      if (requestedAt === navigation.current) setBusy(false);
    }
  }

  async function saveTitle(title: string) {
    if (!item || savingTitle || conflict || title === item.title) return;
    const requestedAt = navigation.current;
    setDraft(title);
    setSavingTitle(true);
    setMessage("");
    setError("");
    try {
      const result = await api.update(item.id, title, item.version,
        keys.current(["update", item.id, title, item.version]));
      setListingVersion(current => current + 1);
      void cacheObject(session, result).catch(() => {});
      if (requestedAt !== navigation.current) return;
      updateItem(result);
      setDraft(undefined);
      setMessage("已儲存。");
    } catch (reason) {
      if (requestedAt !== navigation.current) return;
      if (reason instanceof ApiError && reason.status === 409) {
        setConflict(true);
        setError("物件版本有更新。請載入最新版本，核對標題後再儲存。");
      } else showError(reason);
    } finally {
      if (requestedAt === navigation.current) setSavingTitle(false);
    }
  }

  async function reload() {
    if (!item) return;
    const requestedAt = navigation.current;
    setSavingTitle(true);
    setError("");
    setMessage("");
    try {
      const latest = await cachedObject(session, item.id);
      if (requestedAt !== navigation.current) return;
      updateItem(latest);
      setConflict(false);
      setMessage("已載入最新版本。");
    } catch (reason) {
      if (requestedAt === navigation.current) showError(reason);
    } finally {
      if (requestedAt === navigation.current) setSavingTitle(false);
    }
  }

  function updateItem(result: WorkspaceObject) {
    setItem(current => (current?.id === result.id && current.version <= result.version ? result : current));
    recordRecent(result);
    setObjects(current => current?.map(entry =>
      entry.id === result.id && entry.version <= result.version ? result : entry,
    ));
  }

  function openResult(result: WorkspaceObject) {
    if (item?.id === result.id) {
      setNavigationKey(current => current + 1);
      return;
    }
    clearPage("open");
    showObject(result);
    const controller = new AbortController();
    routeLoad.current = controller;
    void cachedObject(session, result.id, controller.signal)
      .then(latest => {
        if (!controller.signal.aborted) updateItem(latest);
      }).catch(reason => {
        if (controller.signal.aborted) return;
        if (accessDenied(reason)) {
          setItem(undefined);
          setRecent(current => current.filter(entry => entry.id !== result.id));
          setObjects(current => current?.filter(entry => entry.id !== result.id));
        }
        showError(reason);
      });
  }

  const destinationsList = Object.entries(destinations) as [Mode, string[]][];
  return (
    <WorkspaceShell workspaceId={session.workspaceId} leave={leave} navigationKey={navigationKey}
      sidebar={<>
        <CommandMenu api={api} recent={recent} openObject={openResult}
          commands={destinationsList.map(([id, [label]]) => ({ id, label, run: () => changeMode(id) }))} />
        <nav aria-label="工作空間導覽">
          {destinationsList.map(([id, [label, path]]) => (
            <button key={id} type="button" aria-current={!item && mode === id ? "page" : undefined}
              onClick={() => changeMode(id)}>
              <Icon path={path} />{label}
            </button>
          ))}
        </nav>
        <ObjectLinks label="最近開啟" items={recent} selected={item?.id} open={openResult} />
        <ObjectLinks label="物件" items={objects} selected={item?.id} open={openResult} reorderKey={session.workspaceId} />
      </>}>
      <article className={item?.kind === "collection" || item?.kind === "view" || !item ? "sheet" : "sheet document-sheet"}>
        <div className="page-heading">
          <h1 tabIndex={-1} ref={heading}>
            {item ? (
              <span key={item.id} className="inline-title" role="textbox" aria-label="標題"
                aria-readonly={savingTitle || conflict} contentEditable={savingTitle || conflict ? false : "plaintext-only"}
                suppressContentEditableWarning
                onBlur={event => {
                  if (savingTitle || conflict) return;
                  const next = event.currentTarget.innerText.trim().replace(/[\r\n]+/g, " ") || item.title;
                  event.currentTarget.textContent = next;
                  if (next !== draft) void saveTitle(next);
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  if (event.key === "Escape") {
                    event.currentTarget.textContent = draft ?? item.title;
                    event.currentTarget.blur();
                  }
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}>{draft ?? item.title}</span>
            ) : destinations[mode][0]}
          </h1>
        </div>
        {error && <p className="error title-error" role="alert">{error}</p>}
        {draft !== undefined && !savingTitle && (
          <div className="actions title-recovery">
            <button type="button" className="secondary" disabled={conflict} onClick={() => void saveTitle(draft)}>儲存標題</button>
            <button type="button" className="secondary" onClick={() => void reload()}>載入最新版本</button>
            <button type="button" className="secondary" onClick={() => {
              setDraft(undefined);
              setConflict(false);
              setError("");
            }}>放棄修改</button>
          </div>
        )}
        {(message || savingTitle) && <p className="visually-hidden" role="status">{savingTitle ? "儲存標題中…" : message}</p>}
        {fieldError && ["fields", "query"].includes(mode) && (
          <p className="error" role="alert">
            {fieldError}{" "}
            <button className="secondary" onClick={() => void refreshFields().catch(reason => setFieldError(reason.message))}>
              重新載入欄位
            </button>
          </p>
        )}
        {mode === "browse" && (
          <Results api={api} criteria={{}} fields={fields} open={openResult} name="物件列表" />
        )}
        {mode === "fields" && <FieldCatalog api={api} fields={fields} refresh={refreshFields} />}
        {mode === "query" && <QueryEditor api={api} fields={fields} open={openResult} />}
        {!item && ["open", "create", "collection"].includes(mode) && (
          <form className="object-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
            {mode === "open" ? (
              <label>Object ID
                <input name="objectId" required disabled={busy} value={lookup}
                  onChange={event => setLookup(event.target.value)} />
              </label>
            ) : (
              <label>標題
                <input name="title" required disabled={busy} value={newTitle}
                  onChange={event => setNewTitle(event.target.value)} />
              </label>
            )}
            <button disabled={busy || !(mode === "open" ? lookup.trim() : newTitle.trim())}>
              {busy ? "處理中…" : mode === "open" ? "開啟" : mode === "collection" ? "建立集合" : "建立"}
            </button>
          </form>
        )}
        {item && (
          <>
            {item.kind === "collection" ? (
              <Collection key={item.id} api={api} fields={fields} open={openResult} item={item} update={updateItem} />
            ) : item.kind === "view" ? (
              <ViewPanel key={item.id} api={api} fields={fields} open={openResult} item={item} update={updateItem} />
            ) : null}
            <ObjectEditor key={"body:" + item.id} session={session} objectId={item.id} />
            <details className="object-metadata" key={"metadata:" + item.id}>
              <summary>物件屬性</summary>
              {fieldError && <p className="error" role="alert">
                {fieldError}{" "}
                <button className="secondary" onClick={() => void refreshFields().catch(reason => setFieldError(reason.message))}>
                  重新載入欄位
                </button>
              </p>}
              <ObjectFields session={session} open={openResult} refresh={refreshFields} api={api} fields={fields} item={item} update={updateItem} />
              <details className="object-info">
                <summary>物件資訊</summary>
                <dl>
                  <dt>Object ID</dt>
                  <dd><code>{item.id}</code></dd>
                  <dt>版本</dt>
                  <dd>{item.version}</dd>
                </dl>
              </details>
            </details>
          </>
        )}
      </article>
    </WorkspaceShell>
  );
}

function App() {
  const [session, setSession] = useState<Session | undefined>(restoreSession);
  function leave() {
    forgetSession();
    if (session) {
      try { sessionStorage.removeItem("klac.recent." + session.workspaceId); } catch { /* Optional browser storage. */ }
    }
    setSession(undefined);
  }
  useEffect(() => {
    function checkWorkspace() {
      if (session && query().get("workspace") !== session.workspaceId) leave();
    }
    window.addEventListener("popstate", checkWorkspace);
    return () => window.removeEventListener("popstate", checkWorkspace);
  }, [session]);
  return (
    <main className={session ? "app-main" : "login-main"}>
      {session ? (
        <Workspace key={session.workspaceId} session={session} leave={leave} />
      ) : (
        <Connect onConnect={next => {
          if (query().get("workspace") !== next.workspaceId) setLocation(next.workspaceId);
          rememberSession(next);
          setSession(next);
        }} />
      )}
    </main>
  );
}

registerOfflineShell();
createRoot(document.getElementById("root")!).render(<App />);
