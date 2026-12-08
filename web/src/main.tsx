import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, objectApi, operationKey, type Session, type WorkspaceObject } from "@klac/core";
import "./style.css";

const query = () => new URLSearchParams(window.location.search);

function setLocation(workspaceId: string, objectId?: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("workspace", workspaceId);
  if (objectId) url.searchParams.set("object", objectId);
  else url.searchParams.delete("object");
  history.replaceState(null, "", url);
}

function Connect({ onConnect }: { onConnect: (session: Session) => void }) {
  const [workspaceId, setWorkspace] = useState(query().get("workspace") ?? "");
  const [token, setToken] = useState("");
  return <section className="sheet">
    <h1>開啟工作空間</h1>
    <form onSubmit={event => {
      event.preventDefault();
      if (workspaceId.trim() && token.trim()) onConnect({ workspaceId: workspaceId.trim(), token: token.trim() });
    }}>
      <label>Workspace ID<input required name="workspace" autoCapitalize="none" spellCheck={false}
        value={workspaceId} onChange={e => setWorkspace(e.target.value)} /></label>
      <label>存取權杖<input required name="token" type="password" autoComplete="off"
        value={token} onChange={e => setToken(e.target.value)} /></label>
      <p className="hint">權杖僅保留在本頁，重新整理後需再次輸入。</p>
      <button type="submit" disabled={!workspaceId.trim() || !token.trim()}>進入工作空間</button>
    </form>
  </section>;
}

function Workspace({ session }: { session: Session }) {
  const initialId = useRef(query().get("object") ?? "");
  const api = objectApi(session);
  const [mode, setMode] = useState<"open" | "create">(initialId.current ? "open" : "create");
  const [item, setItem] = useState<WorkspaceObject>();
  const [lookup, setLookup] = useState(initialId.current);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(Boolean(initialId.current));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const keys = useRef(operationKey());
  const mounted = useRef(true);

  function showError(reason: unknown) {
    if (reason instanceof ApiError) {
      setError(reason.message);
      return;
    }
    setError("無法連線至 API。請檢查網路連線後重試。");
  }

  function showObject(result: WorkspaceObject) {
    if (!mounted.current) return;
    setItem(result);
    setTitle(result.title);
    setLookup(result.id);
    setConflict(false);
    setLocation(session.workspaceId, result.id);
  }

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const id = initialId.current;
    if (id) {
      void objectApi(session).get(id, controller.signal).then(result => {
        if (!controller.signal.aborted) showObject(result);
      }).catch(reason => {
        if (!controller.signal.aborted) showError(reason);
      }).finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    }
    return () => { mounted.current = false; controller.abort(); };
  }, [session]);

  function changeMode(next: typeof mode) {
    setMode(next);
    setItem(undefined);
    setLookup("");
    setTitle("");
    setMessage("");
    setError("");
    setConflict(false);
    setLocation(session.workspaceId);
    keys.current = operationKey();
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (item) {
        showObject(await api.update(item.id, title.trim(), item.version,
          keys.current(["update", item.id, title.trim(), item.version])));
        setMessage("已儲存。");
      } else if (mode === "create") {
        showObject(await api.create(title.trim(), keys.current(["create", title.trim()])));
        setMessage("已建立物件。");
      } else {
        showObject(await api.get(lookup.trim()));
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409 && item) {
        setConflict(true);
        setError("物件版本有更新。請載入最新版本，核對標題後再儲存。");
      } else showError(reason);
    } finally {
      setBusy(false);
    }
  }

  async function reload() {
    if (!item) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const latest = await api.get(item.id);
      setItem(latest);
      if (!conflict) setTitle(latest.title);
      setConflict(false);
      setMessage("已載入最新版本。");
    } catch (reason) {
      showError(reason);
    } finally {
      setBusy(false);
    }
  }

  return <section className="sheet">
    <nav aria-label="物件操作">
      <button className="secondary" disabled={busy} onClick={() => changeMode("create")}>新增物件</button>
      <button className="secondary" disabled={busy} onClick={() => changeMode("open")}>依 ID 開啟</button>
    </nav>
    <h1>{item ? item.title : mode === "create" ? "建立物件" : "開啟物件"}</h1>
    {item && <dl>
      <dt>Object ID</dt><dd><code>{item.id}</code></dd>
      <dt>版本</dt><dd>{item.version}</dd>
    </dl>}
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      {!item && mode === "open" ? <label>Object ID<input name="objectId" required disabled={busy}
        value={lookup} onChange={e => setLookup(e.target.value)} /></label> :
        <label>標題<input name="title" required disabled={busy} value={title}
          onChange={e => setTitle(e.target.value)} /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy || conflict || (item ? !title.trim() || title.trim() === item.title :
          mode === "create" ? !title.trim() : !lookup.trim())}>
          {busy ? "處理中…" : item ? "儲存標題" : mode === "create" ? "建立" : "開啟"}
        </button>
        {item && <button type="button" className="secondary" disabled={busy || (!conflict && title !== item.title)}
          onClick={() => void reload()}>載入最新版本</button>}
      </div>
      {message && <p role="status">{message}</p>}
    </form>
  </section>;
}

function App() {
  const [session, setSession] = useState<Session>();
  return <>
    <header><span className="brand" lang="en">Klac</span>
      {session && <div className="session"><span>{session.workspaceId}</span>
        <button className="secondary" onClick={() => setSession(undefined)}>離開</button></div>}
    </header>
    <main>{session ? <Workspace session={session} /> : <Connect onConnect={next => {
      if (query().get("workspace") !== next.workspaceId) setLocation(next.workspaceId);
      setSession(next);
    }} />}</main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
