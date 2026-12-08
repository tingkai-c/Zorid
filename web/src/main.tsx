import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Files, Filter, FolderPlus, LayoutGrid, Plus, SlidersHorizontal } from "lucide-react";
import { createRoot } from "react-dom/client";
import {
  ApiError,
  objectApi,
  operationKey,
  type PropertyDefinition,
  type Session,
  type WorkspaceObject,
} from "@klac/core";
import { FieldCatalog } from "./fields";
import { FileLibrary } from "./files";
import { Results } from "./results";
import { QueryEditor } from "./views";
import { CommandMenu } from "./commands";
import { accessDenied, cachedFields, cachedObject, cacheObject, forgetSession, rememberSession, restoreSession } from "./sync/offline";
import { startPropertySync } from "./sync/property-queue";
import { registerOfflineShell } from "./sync/shell";
import { Button } from "./ui/button";
import { WorkspaceShell } from "./workspace-shell";
import { ObjectLinks } from "./object-links";
import { ObjectPage, type ObjectPageWorkspace } from "./object-page";
import { ObjectPeek } from "./object-peek";
import { OpenInlineObjectContext, type OpenInlineObject } from "./inline-object-navigation";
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
        <Button type="submit" variant="solid" disabled={!workspaceId.trim() || !token.trim()}>
          進入工作空間
        </Button>
      </form>
    </section>
  );
}

const destinations = {
  browse: { label: "所有物件", icon: LayoutGrid },
  files: { label: "檔案庫", icon: Files },
  create: { label: "新增物件", icon: Plus },
  open: { label: "依 ID 開啟", icon: ArrowUpRight },
  fields: { label: "欄位目錄", icon: SlidersHorizontal },
  collection: { label: "新增集合", icon: FolderPlus },
  query: { label: "查詢與檢視", icon: Filter },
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
  const [busy, setBusy] = useState(Boolean(query().get("object")));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const keys = useRef(operationKey());
  const navigation = useRef(0);
  const [navigationKey, setNavigationKey] = useState(0);
  const routeLoad = useRef<AbortController>(null);
  const peekLoad = useRef<AbortController>(null);
  const [peek, setPeek] = useState<{
    item: WorkspaceObject;
    trigger: HTMLAnchorElement;
    error: string;
    open: boolean;
    restoreFocus: boolean;
    updateRow: Parameters<OpenInlineObject>[2];
  }>();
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

  function closePeek(restoreFocus: boolean) {
    peekLoad.current?.abort();
    setPeek(current => current?.open ? { ...current, open: false, restoreFocus } : current);
  }

  function clearPage(next: Mode, closeDrawer = true) {
    closePeek(false);
    routeLoad.current?.abort();
    navigation.current++;
    if (closeDrawer) setNavigationKey(current => current + 1);
    setMode(next);
    setItem(undefined);
    setLookup("");
    setNewTitle("");
    setMessage("");
    setError("");
    setBusy(false);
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
      peekLoad.current?.abort();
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

  function updateItem(result: WorkspaceObject) {
    setItem(current => (current?.id === result.id && current.version <= result.version ? result : current));
    recordRecent(result);
    setObjects(current => current?.map(entry =>
      entry.id === result.id && entry.version <= result.version ? result : entry,
    ));
  }

  function openResult(result: WorkspaceObject) {
    if (item?.id === result.id) {
      closePeek(false);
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

  const openPeek: OpenInlineObject = (result, trigger, updateRow) => {
    if (item?.id === result.id) {
      openResult(result);
      return;
    }
    if (peek?.open && peek.item.id === result.id) return;
    peekLoad.current?.abort();
    const controller = new AbortController();
    peekLoad.current = controller;
    setPeek({ item: result, trigger: peek?.open ? peek.trigger : trigger, error: "", open: true, restoreFocus: true, updateRow });
    recordRecent(result);
    void cachedObject(session, result.id, controller.signal).then(latest => {
      if (!controller.signal.aborted) applyPeekUpdate(latest, updateRow);
    }, reason => {
      if (controller.signal.aborted) return;
      if (accessDenied(reason)) {
        setRecent(current => current.filter(entry => entry.id !== result.id));
        setObjects(current => current?.filter(entry => entry.id !== result.id));
      }
      setPeek(current => current?.item.id === result.id ? { ...current, error:
        reason instanceof ApiError ? reason.message : "無法載入物件。請檢查網路連線後重試。",
      } : current);
    });
  };

  function applyPeekUpdate(result: WorkspaceObject, updateRow: Parameters<OpenInlineObject>[2]) {
    updateItem(result);
    updateRow(result);
    setPeek(current => current?.item.id === result.id && current.item.version <= result.version
      ? { ...current, item: result } : current);
  }

  function titleSaved(result: WorkspaceObject) {
    updateItem(result);
    setListingVersion(current => current + 1);
  }

  const workspace: ObjectPageWorkspace = {
    api, session, fields, fieldError, refreshFields, open: openResult,
    retryFields: () => { void refreshFields().catch(reason => setFieldError(reason.message)); },
  };

  const destinationIds = Object.keys(destinations) as Mode[];
  return (
    <WorkspaceShell workspaceId={session.workspaceId} leave={leave} navigationKey={navigationKey}
      sidebar={<>
        <CommandMenu api={api} recent={recent} openObject={openResult} disabled={peek?.open}
          commands={destinationIds.map(id => ({ id, ...destinations[id], run: () => changeMode(id) }))} />
        <nav className="sidebar-group" aria-label="工作空間">
          <a href={`?${new URLSearchParams({ workspace: session.workspaceId, section: "files" })}`}
            aria-current={mode === "files" ? "page" : undefined}
            onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              changeMode("files");
            }}>
            <Files size={18} aria-hidden="true" />檔案庫
          </a>
        </nav>
        <ObjectLinks label="最近開啟" items={recent} selected={item?.id} open={openResult} />
        <ObjectLinks label="物件" items={objects} selected={item?.id} open={openResult} reorderKey={session.workspaceId} />
      </>}>
      <OpenInlineObjectContext value={openPeek}>
        {item ? (
          <ObjectPage key={item.id} workspace={workspace} item={item} update={updateItem}
            titleSaved={titleSaved} heading={heading} notice={message} loadError={error} />
        ) : (
          <article className="sheet">
            <div className="page-heading">
              <h1 tabIndex={-1} ref={heading}>{destinations[mode].label}</h1>
            </div>
            {error && <p className="error title-error" role="alert">{error}</p>}
            {fieldError && ["fields", "query"].includes(mode) && (
              <p className="error" role="alert">
                {fieldError}{" "}
                <Button onClick={() => void refreshFields().catch(reason => setFieldError(reason.message))}>
                  重新載入欄位
                </Button>
              </p>
            )}
            {mode === "browse" && (
              <Results api={api} criteria={{}} fields={fields} open={openResult} name="物件列表" />
            )}
            {mode === "files" && <FileLibrary api={api} open={openResult}
              published={() => setListingVersion(current => current + 1)} />}
            {mode === "fields" && <FieldCatalog api={api} fields={fields} refresh={refreshFields} />}
            {mode === "query" && <QueryEditor api={api} fields={fields} open={openResult} />}
            {["open", "create", "collection"].includes(mode) && (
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
                <Button type="submit" variant="solid" disabled={busy || !(mode === "open" ? lookup.trim() : newTitle.trim())}>
                  {busy ? "處理中…" : mode === "open" ? "開啟" : mode === "collection" ? "建立集合" : "建立"}
                </Button>
              </form>
            )}
          </article>
        )}
        {peek && <ObjectPeek workspace={workspace} item={peek.item} trigger={peek.trigger} open={peek.open}
          error={peek.error} restoreFocus={peek.restoreFocus} close={() => closePeek(true)} expand={openResult}
          closed={() => {
            if (!peek.restoreFocus) heading.current?.focus();
            setPeek(current => current?.open ? current : undefined);
          }}
          update={result => applyPeekUpdate(result, peek.updateRow)}
          titleSaved={result => {
            applyPeekUpdate(result, peek.updateRow);
            setListingVersion(current => current + 1);
          }} />}
      </OpenInlineObjectContext>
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
