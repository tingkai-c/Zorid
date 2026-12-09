import { isNativeSession, isTemporaryNativeSession, loadWorkspaceSession, sessionActor, signOutWorkspace, signedOut, workspaceApi } from "./workspace-session";
import { AccessPage, DeviceAccess, SignInAccess, TokenAccess } from "./access-page";
import { nativeAuth } from "./native-auth";
import { NativeSignIn } from "./native-sign-in";
import { GoogleSettings } from "./google-access";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Filter, FolderPlus, LayoutGrid, ListChecks, Plus, SlidersHorizontal, Upload } from "lucide-react";
import { createRoot } from "react-dom/client";
import {
  ApiError,
  operationKey,
  type PropertyDefinition,
  type Session,
  type WorkspaceObject,
} from "@zorid/core";
import { parseSource, sourceHref, type SourceRef } from "@zorid/core/source";
import { FieldCatalog } from "./fields";
import { useSharedPDFs } from "./pdf-share";
import { SharedPDFNotice, WorkspaceImport } from "./workspace-import";
import { Results } from "./results";
import { QueryEditor } from "./views";
import { CommandMenu } from "./commands";
import { IndexJobs } from "./index-jobs";
import { accessDenied, cachedFields, cachedObject, cacheObject, forgetSession, rememberSession, restoreSession } from "./sync/offline";
import { startPropertySync } from "./sync/property-queue";
import { registerOfflineShell } from "./sync/shell";
import { Button } from "./ui/button";
import { WorkspaceShell } from "./workspace-shell";
import { clearTokenTabs, TabFilePosition, useWorkspaceTabs } from "./workspace-tabs";
import { WorkspaceTabStrip, workspaceTabId, workspaceTabPanelId } from "./workspace-tab-strip";
import { ObjectLinks } from "./object-links";
import { ObjectPage, type ObjectPageWorkspace } from "./object-page";
import { ObjectPeek } from "./object-peek";
import { OpenInlineObjectContext, type OpenInlineObject } from "./inline-object-navigation";
import "./style.css";
import "./shell.css";

const query = () => new URLSearchParams(window.location.search);
const sourceParams = ["source", "version", "page", "block"];
const isSourceLocation = (params: URLSearchParams) => sourceParams.some(key => params.has(key));

function setLocation(workspaceId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("workspace", workspaceId);
  url.searchParams.delete("object");
  for (const key of sourceParams) url.searchParams.delete(key);
  url.searchParams.delete("section");
  if (url.href !== window.location.href) history.replaceState(null, "", url);
}

function workspaceLocation(workspace: string, object?: string, section: Mode = "browse") {
  const params = new URLSearchParams({ workspace });
  if (object) params.set("object", object);
  else if (section !== "browse") params.set("section", section);
  return "?" + params;
}

const destinations = {
  browse: { label: "所有物件", icon: LayoutGrid },
  create: { label: "新增物件", icon: Plus },
  index: { label: "索引狀態", icon: ListChecks },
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
function recentKey(session: Session) {
  const actor = sessionActor(session);
  return "klac.recent." + (actor ? JSON.stringify([actor, session.workspaceId]) : session.workspaceId);
}

function readRecent(session: Session): WorkspaceObject[] {
  try {
    const items: WorkspaceObject[] = JSON.parse(sessionStorage.getItem(recentKey(session)) ?? "[]");
    if (Array.isArray(items)) return items.filter(item => item?.workspaceId === session.workspaceId);
  } catch { /* Recent navigation is optional when browser storage is unavailable. */ }
  return [];
}

interface FileTab {
  item: WorkspaceObject;
  source?: SourceRef;
  position: ReturnType<typeof useWorkspaceTabs>["filePosition"];
}

function Workspace({ session, leave, share, logoutError, loggingOut }: {
  session: Session;
  leave: () => void;
  logoutError: string;
  loggingOut: boolean;
  share: ReturnType<typeof useSharedPDFs>;
}) {
  const api = useMemo(() => workspaceApi(session), [session]);
  const tabs = useWorkspaceTabs(session);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const tabPanel = useRef<HTMLDivElement>(null);
  const openCommand = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (tabPanel.current) tabsRef.current.restoreScroll(tabPanel.current);
  }, [tabs.entry.id]);
  useEffect(() => {
    if (tabs.searchRequest) openCommand.current?.();
  }, [tabs.searchRequest]);
  useEffect(() => startPropertySync(session), [session]);
  const [fields, setFields] = useState<PropertyDefinition[]>([]);
  const [fieldError, setFieldError] = useState("");
  const [objects, setObjects] = useState<WorkspaceObject[]>();
  const [recent, setRecent] = useState(() => readRecent(session));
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
      sessionStorage.setItem(recentKey(session), JSON.stringify(recent));
    } catch { /* The in-memory list is still available. */ }
  }, [recent, session]);

  const [mode, setMode] = useState<Mode>(readMode);
  const [item, setItem] = useState<WorkspaceObject>();
  const [source, setSource] = useState<SourceRef>();
  const [savedFileTabs, setSavedFileTabs] = useState<Map<string, FileTab>>(() => new Map());
  const [sourceEntry, setSourceEntry] = useState(() => isSourceLocation(query()));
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
  const filePicker = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [mode, item?.id, navigationKey]);

  const recordRecent = useCallback((result: WorkspaceObject) => {
    const { id, title, kind, icon, workspaceId, version } = result;
    setRecent(current => [
      { id, title, kind, icon, workspaceId, version },
      ...current.filter(entry => entry.id !== id),
    ].slice(0, 12));
  }, []);

  const showObject = useCallback((result: WorkspaceObject, push = true, target?: SourceRef) => {
    setItem(result);
    setSource(target);
    setSourceEntry(Boolean(target));
    setMode("open");
    setLookup(result.id);
    recordRecent(result);
    if (push && !target) tabsRef.current.navigate(workspaceLocation(session.workspaceId, result.id), false);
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
    setSource(undefined);
    setSourceEntry(false);
    setLookup("");
    setNewTitle("");
    setMessage("");
    setError("");
    setBusy(false);
    keys.current = operationKey();
  }

  useEffect(() => {
    function restore(closeDrawer: boolean) {
      const params = query();
      const targetsSource = isSourceLocation(params);
      const workspace = params.get("workspace");
      if (workspace !== session.workspaceId && (workspace !== null || !targetsSource)) return;
      clearPage(readMode(), closeDrawer);
      setSourceEntry(targetsSource);
      const id = params.get("object");
      const target = targetsSource ? parseSource(window.location.href) : undefined;
      if (targetsSource && !target) {
        setError("來源連結格式不正確。");
        return;
      }
      if (!id) return;
      setLookup(id);
      setBusy(true);
      const controller = new AbortController();
      routeLoad.current = controller;
      const signal = controller.signal;
      void (target ? api.get(id, AbortSignal.any([signal, AbortSignal.timeout(5_000)]))
        : cachedObject(session, id, signal))
        .then(result => {
          if (signal.aborted) return;
          if (result.workspaceId !== session.workspaceId || (target?.versionId && result.kind !== "file")) {
            setError("找不到來源。");
            return;
          }
          showObject(result, false, target ?? undefined);
        })
        .catch(reason => {
          if (signal.aborted) return;
          if (target && accessDenied(reason)) {
            setRecent(current => current.filter(entry => entry.id !== id));
            setObjects(current => current?.filter(entry => entry.id !== id));
            setError("無法開啟來源。請確認你有此工作空間及來源的存取權限。");
          } else showError(reason);
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }
    const onPopState = () => restore(true);
    restore(false);
    window.addEventListener("popstate", onPopState);
    return () => {
      routeLoad.current?.abort();
      peekLoad.current?.abort();
      navigation.current++;
      window.removeEventListener("popstate", onPopState);
    };
  }, [api, session, showObject]);

  function changeMode(next: Mode) {
    void refreshFields().catch(reason => setFieldError(reason.message));
    clearPage(next);
    tabs.navigate(workspaceLocation(session.workspaceId, undefined, next), false);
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
    tabs.setObjectAppearance(result);
    setItem(current => (current?.id === result.id && current.version <= result.version ? result : current));
    recordRecent(result);
    setObjects(current => current?.map(entry =>
      entry.id === result.id && entry.version <= result.version ? result : entry,
    ));
  }

  function openResult(result: WorkspaceObject) {
    if (item?.id === result.id && !source) {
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

  function openSearchSource(target: SourceRef) {
    if (target.workspaceId !== session.workspaceId) return;
    tabs.navigate(sourceHref(target), true, { fromKlacSearch: true });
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
  const hideCachedNavigation = sourceEntry && !source;
  const activeTitle = item?.title ?? (!busy && !sourceEntry && mode !== "open" ? destinations[mode].label : undefined);
  useEffect(() => {
    if (activeTitle) tabsRef.current.setTitle(activeTitle, tabs.entry.href);
  }, [activeTitle, tabs.entry.href]);
  useEffect(() => {
    if (item) tabsRef.current.setObjectAppearance(item);
  }, [item, tabs.entry.href]);
  const activeFileTab = item?.kind === "file" ? tabs.entry.id : undefined;
  const openTabEntries = tabs.tabs.map(tab => tab.entryId).sort().join(" ");
  useLayoutEffect(() => {
    const open = new Set(openTabEntries.split(" "));
    setSavedFileTabs(previous => {
      const known = activeFileTab && previous.get(activeFileTab);
      if ((!activeFileTab || (known && known.item === item && known.source === source)) &&
          [...previous.keys()].every(id => open.has(id))) return previous;
      const next = new Map([...previous].filter(([id]) => open.has(id)));
      if (activeFileTab && item) next.set(activeFileTab, { item, source, position: tabsRef.current.filePosition });
      return next;
    });
  }, [activeFileTab, item, source, openTabEntries]);
  const visibleTabEntries = new Set(openTabEntries.split(" "));
  const fileTabs = new Map([...savedFileTabs].filter(([id]) => visibleTabEntries.has(id)));
  if (activeFileTab && item) fileTabs.set(activeFileTab, { item, source, position: tabs.filePosition });
  return (
    <WorkspaceShell workspaceId={session.workspaceId} leave={leave} loggingOut={loggingOut} navigationKey={navigationKey}
      accountSettings={sessionActor(session) && !isNativeSession(session) && <GoogleSettings />}
      tabs={<WorkspaceTabStrip api={api} model={tabs}
        labels={Object.fromEntries(destinationIds.map(id => [id, destinations[id].label]))} />}
      sidebar={<>
        <CommandMenu workspaceId={session.workspaceId} api={api} recent={hideCachedNavigation ? [] : recent} openObject={openResult}
          openSource={openSearchSource} disabled={peek?.open} openRef={openCommand}
          openInTab={href => tabs.navigate(href, true, undefined, true)}
          commands={destinationIds.map(id => ({ id, ...destinations[id], run: () => changeMode(id) }))} />
        {!hideCachedNavigation && <>
          <ObjectLinks api={api} label="最近開啟" items={recent} selected={item?.id} open={openResult} />
          <ObjectLinks api={api} label="物件" items={objects} selected={item?.id} open={openResult} reorderKey={session.workspaceId} />
        </>}
      </>}>
      <div className="workspace-tab-panel" id={workspaceTabPanelId} role="tabpanel"
        aria-labelledby={workspaceTabId(tabs.tab.id)} ref={tabPanel}>
      {isTemporaryNativeSession(session) && <p className="session-notice" role="status">
        這個裝置無法安全保存登入狀態。關閉應用程式後，需要重新登入。
      </p>}
      {logoutError && <p className="logout-error" role="alert">{logoutError}</p>}
      <WorkspaceImport api={api} workspaceId={session.workspaceId} share={share} chooseWorkspace={leave} picker={filePicker}
        onUpload={result => {
          void cacheObject(session, result).catch(() => {});
          setListingVersion(current => current + 1);
          clearPage("open");
          showObject(result);
          setMessage("已匯入檔案。");
        }} />
      <OpenInlineObjectContext value={openPeek}>
        {sourceEntry && history.state?.fromKlacSearch && (
          <Button variant="ghost" className="search-return" onClick={() => tabs.travel(-1)}>
            <ArrowLeft size={16} aria-hidden="true" />返回搜尋結果
          </Button>
        )}
        {[...fileTabs].map(([id, file]) => {
          const active = id === activeFileTab;
          return <div key={id} className="workspace-file-tab" data-inactive={!active || undefined}
            inert={!active} aria-hidden={!active || undefined}>
            <TabFilePosition value={file.position}>
              <ObjectPage workspace={workspace} item={file.item} update={updateItem} source={file.source}
                titleSaved={titleSaved} heading={active ? heading : undefined}
                notice={active ? message : undefined} loadError={active ? error : undefined} />
            </TabFilePosition>
          </div>;
        })}
        {activeFileTab ? null : item ? (
          <ObjectPage key={`${tabs.entry.id}:${item.id}`} workspace={workspace} item={item} update={updateItem} source={source}
            titleSaved={titleSaved} heading={heading} notice={message} loadError={error} />
        ) : (
          <article className="sheet">
            <div className="page-heading">
              <h1 tabIndex={-1} ref={heading}>{sourceEntry ? "開啟來源" : destinations[mode].label}</h1>
              {!sourceEntry && mode === "browse" && (
                <Button onClick={() => filePicker.current?.click()}>
                  <Upload size={16} aria-hidden="true" />匯入檔案
                </Button>
              )}
            </div>
            {error && <p className="error title-error" role="alert">{error}</p>}
            {!sourceEntry && fieldError && ["fields", "query"].includes(mode) && (
              <p className="error" role="alert">
                {fieldError}{" "}
                <Button onClick={() => void refreshFields().catch(reason => setFieldError(reason.message))}>
                  重新載入欄位
                </Button>
              </p>
            )}
            {sourceEntry && busy && <p role="status">載入來源中…</p>}
            {!sourceEntry && mode === "browse" && (
              <Results api={api} criteria={{}} fields={fields} open={openResult} name="物件列表" empty={
                <div className="actions">
                  <Button variant="solid" onClick={() => changeMode("create")}>
                    <Plus size={16} aria-hidden="true" />新增第一則筆記
                  </Button>
                </div>
              } />
            )}
            {!sourceEntry && mode === "fields" && <FieldCatalog api={api} fields={fields} refresh={refreshFields} />}
            {!sourceEntry && mode === "query" && <QueryEditor api={api} fields={fields} open={openResult} />}
            {!sourceEntry && mode === "index" && <IndexJobs api={api} />}
            {!sourceEntry && ["open", "create", "collection"].includes(mode) && (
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
      </div>
    </WorkspaceShell>
  );
}

function App() {
  const share = useSharedPDFs();
  const device = window.location.pathname === "/device";
  const [native] = useState(() => device ? undefined : nativeAuth());
  const [session, setSession] = useState<Session | undefined>(() => {
    const saved = restoreSession();
    const target = query().get("workspace");
    return !device && (!target || target === saved?.workspaceId) ? saved : undefined;
  });
  const [requestedWorkspace, setRequestedWorkspace] = useState(() => query().get("workspace"));
  const [checking, setChecking] = useState(!session);
  const [authError, setAuthError] = useState("");
  const [retrySession, setRetrySession] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const expire = useCallback(() => {
    setSession(undefined);
    setAuthError("登入已過期，請重新登入。");
  }, []);

  function connect(next: Session) {
    if (!device) {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("workspace")) {
        url.searchParams.set("workspace", next.workspaceId);
        history.replaceState(null, "", url);
      }
      setRequestedWorkspace(url.searchParams.get("workspace"));
    }
    setSession(next);
    setAuthError("");
  }

  async function connectAuthenticated() {
    const next = await loadWorkspaceSession(expire, false, native);
    forgetSession();
    connect(next);
  }

  useEffect(() => {
    if (!checking) return;
    let current = true;
    void loadWorkspaceSession(expire, !device, native).then(next => {
      if (current) {
        setRetrySession(false);
        connect(next);
      }
    }).catch(reason => {
      if (!current) return;
      const unavailable = !signedOut(reason);
      setRetrySession(Boolean(native) && unavailable);
      if (unavailable && (device || native)) setAuthError("無法確認登入狀態。請檢查網路連線後重試。");
    }).finally(() => {
      if (current) setChecking(false);
    });
    return () => { current = false; };
  }, [checking, device, expire, native]);

  useEffect(() => {
    const onPop = () => setRequestedWorkspace(query().get("workspace"));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  async function leave() {
    if (!session || loggingOut) return;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await signOutWorkspace(session);
      forgetSession();
      clearTokenTabs(session);
      try { sessionStorage.removeItem(recentKey(session)); } catch { /* Optional browser storage. */ }
      setSession(undefined);
    } catch {
      setLogoutError("無法登出。請檢查網路連線後重試。");
    } finally {
      setLoggingOut(false);
    }
  }

  if (checking) return <AccessPage title={device ? "裝置授權" : "登入 Zorid"}>
    <p role="status">確認登入狀態中…</p>
  </AccessPage>;
  if (device && session) return <DeviceAccess expired={expire} />;
  if (!session) {
    const fallback = !device && <TokenAccess native={Boolean(native)} onConnect={next => {
      try { sessionStorage.removeItem(recentKey(next)); } catch { /* Optional browser storage. */ }
      clearTokenTabs(next);
      if (query().get("workspace") !== next.workspaceId) setLocation(next.workspaceId);
      rememberSession(next);
      connect(next);
    }} />;
    const notices = <>
      {!device && <SharedPDFNotice share={share} />}
      {authError && <p role="status">{authError}</p>}
    </>;
    if (native && retrySession) return <AccessPage title="登入 Zorid">
      {notices}
      <Button variant="solid" onClick={() => {
        setAuthError("");
        setChecking(true);
      }}>重試連線</Button>
      {fallback}
    </AccessPage>;
    if (native) return <NativeSignIn auth={native} onConnect={connectAuthenticated} fallback={fallback}>
      {notices}
    </NativeSignIn>;
    return <SignInAccess device={device} onConnect={connectAuthenticated} requestedWorkspace={requestedWorkspace}
      fallback={fallback}>
      {notices}
    </SignInAccess>;
  }
  if (requestedWorkspace && requestedWorkspace !== session.workspaceId) return <AccessPage title="無法開啟工作空間">
    <p>這個連結指向其他工作空間。</p>
    <div className="actions">
      <Button variant="solid" onClick={() => {
        setLocation(session.workspaceId);
        setRequestedWorkspace(session.workspaceId);
      }}>返回目前的工作空間</Button>
      <Button variant="ghost" disabled={loggingOut} onClick={() => void leave()}>登出</Button>
    </div>
    {logoutError && <p role="alert">{logoutError}</p>}
  </AccessPage>;
  return <main className="app-main">
    <Workspace key={recentKey(session)} session={session} leave={() => void leave()} share={share}
      loggingOut={loggingOut} logoutError={logoutError} />
  </main>;
}

registerOfflineShell();
createRoot(document.getElementById("root")!).render(<App />);
