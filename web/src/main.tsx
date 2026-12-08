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
import "./style.css";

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
        <p className="hint">權杖僅保留在本頁，重新整理後需再次輸入。</p>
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
function Workspace({ session }: { session: Session }) {
  const initialId = useRef(query().get("object") ?? "");
  const api = useMemo(() => objectApi(session), [session]);
  const [fields, setFields] = useState<PropertyDefinition[]>([]);
  const [fieldError, setFieldError] = useState("");
  const refreshFields = useCallback(async () => {
    setFields((await api.fields()).items);
    setFieldError("");
  }, [api]);
  useEffect(() => {
    void refreshFields().catch((e) => setFieldError(e.message));
  }, [refreshFields]);
  const [mode, setMode] = useState<Mode>(readMode);
  const [item, setItem] = useState<WorkspaceObject>();
  const [lookup, setLookup] = useState(initialId.current);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(Boolean(initialId.current));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const keys = useRef(operationKey());
  const mounted = useRef(true);
  const navigation = useRef(0);
  const renderedAt = navigation.current;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [mode, item?.id]);

  function showError(reason: unknown) {
    if (reason instanceof ApiError) {
      setError(reason.message);
      return;
    }
    setError("無法連線至 API。請檢查網路連線後重試。");
  }

  function showObject(result: WorkspaceObject, push = true) {
    if (!mounted.current) return;
    setItem(result);
    setMode("open");
    setTitle(result.title);
    setLookup(result.id);
    setConflict(false);
    setLocation(session.workspaceId, result.id, "open", push);
  }

  useEffect(() => {
    mounted.current = true;
    let controller: AbortController | undefined;
    function restore() {
      controller?.abort();
      if (query().get("workspace") !== session.workspaceId) return;
      navigation.current++;
      const restoring = new AbortController();
      controller = restoring;
      const id = query().get("object");
      clearPage(readMode());
      setLookup(id ?? "");
      setBusy(Boolean(id));
      if (!id) return;
      void api
        .get(id, restoring.signal)
        .then((result) => {
          if (!restoring.signal.aborted) showObject(result, false);
        })
        .catch((reason) => {
          if (!restoring.signal.aborted) showError(reason);
        })
        .finally(() => {
          if (!restoring.signal.aborted) setBusy(false);
        });
    }
    if (initialId.current) restore();
    window.addEventListener("popstate", restore);
    return () => {
      mounted.current = false;
      controller?.abort();
      window.removeEventListener("popstate", restore);
    };
  }, [api, session]);

  function changeMode(next: Mode) {
    navigation.current++;
    void refreshFields().catch((e) => setFieldError(e.message));
    clearPage(next);
    setLocation(session.workspaceId, undefined, next, true);
  }

  function clearPage(next: Mode) {
    setMode(next);
    setItem(undefined);
    setLookup("");
    setTitle("");
    setMessage("");
    setError("");
    setConflict(false);
    keys.current = operationKey();
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      let result: WorkspaceObject;
      let notice = "";
      if (item) {
        result = await api.update(
          item.id,
          title.trim(),
          item.version,
          keys.current(["update", item.id, title.trim(), item.version]),
        );
        notice = "已儲存。";
      } else if (mode === "collection") {
        result = await api.createCollection(title.trim(), keys.current(["collection", title.trim()]));
        notice = "已建立集合。";
      } else if (mode === "create") {
        result = await api.create(title.trim(), keys.current(["create", title.trim()]));
        notice = "已建立物件。";
      } else {
        result = await api.get(lookup.trim());
      }
      if (renderedAt !== navigation.current) return;
      showObject(result, !item);
      setMessage(notice);
    } catch (reason) {
      if (renderedAt !== navigation.current) return;
      if (reason instanceof ApiError && reason.status === 409 && item) {
        setConflict(true);
        setError("物件版本有更新。請載入最新版本，核對標題後再儲存。");
      } else showError(reason);
    } finally {
      if (renderedAt === navigation.current) setBusy(false);
    }
  }

  async function reload() {
    if (!item) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const latest = await api.get(item.id);
      if (renderedAt !== navigation.current) return;
      void refreshFields().catch((e) => setFieldError(e.message));
      setItem(latest);
      if (!conflict) setTitle(latest.title);
      setConflict(false);
      setMessage("已載入最新版本。");
    } catch (reason) {
      if (renderedAt === navigation.current) showError(reason);
    } finally {
      if (renderedAt === navigation.current) setBusy(false);
    }
  }

  function updateItem(result: WorkspaceObject) {
    setItem((current) => (current?.id === result.id && current.version <= result.version ? result : current));
  }

  function openResult(o: WorkspaceObject) {
    if (renderedAt !== navigation.current) return;
    navigation.current++;
    setBusy(false);
    setMessage("");
    setError("");
    keys.current = operationKey();
    showObject(o);
  }
  const titleForm = (
    <form
      className="object-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {!item && mode === "open" ? (
        <label>
          Object ID
          <input
            name="objectId"
            required
            disabled={busy}
            value={lookup}
            onChange={(e) => setLookup(e.target.value)}
          />
        </label>
      ) : (
        <label>
          標題
          <input
            name="title"
            required
            disabled={busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          disabled={
            busy ||
            conflict ||
            (item
              ? !title.trim() || title.trim() === item.title
              : mode === "open"
                ? !lookup.trim()
                : !title.trim())
          }
        >
          {busy
            ? "處理中…"
            : item
              ? "儲存標題"
              : mode === "open"
                ? "開啟"
                : mode === "collection"
                  ? "建立集合"
                  : "建立"}
        </button>
        {item && (
          <button
            type="button"
            className="secondary"
            disabled={busy || (!conflict && title !== item.title)}
            onClick={() => void reload()}
          >
            載入最新版本
          </button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </form>
  );
  return (
    <div className="workspace-shell">
      <aside className="sidebar">
        <CommandMenu
          disabled={busy}
          commands={(Object.keys(destinations) as Mode[]).map((id) => ({
            id,
            label: destinations[id][0],
            run: () => changeMode(id),
          }))}
        />
        <nav aria-label="工作空間導覽">
          {(Object.entries(destinations) as [Mode, string[]][]).map(([k, [label, path]]) => (
            <button
              key={k}
              type="button"
              disabled={busy}
              aria-current={!item && mode === k ? "page" : undefined}
              onClick={() => changeMode(k)}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="17"
                height="17"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={path} />
              </svg>
              {label}
            </button>
          ))}
        </nav>
      </aside>
      <article className="sheet">
        <div className="page-heading">
          <h1 tabIndex={-1} ref={heading}>
            {item ? item.title : destinations[mode][0]}
          </h1>
        </div>
        {fieldError && (
          <p className="error" role="alert">
            {fieldError}{" "}
            <button
              className="secondary"
              onClick={() => void refreshFields().catch((e) => setFieldError(e.message))}
            >
              重新載入欄位
            </button>
          </p>
        )}
        {mode === "browse" && (
          <Results api={api} criteria={{}} fields={fields} open={openResult} name="物件列表" />
        )}
        {mode === "fields" && <FieldCatalog api={api} fields={fields} refresh={refreshFields} />}
        {mode === "query" && <QueryEditor api={api} fields={fields} open={openResult} />}
        {!item && ["open", "create", "collection"].includes(mode) && titleForm}
        {item && (
          <>
            {item.kind === "collection" && (
              <Collection
                key={item.id}
                api={api}
                fields={fields}
                open={openResult}
                item={item}
                update={updateItem}
              />
            )}
            {item.kind === "view" && (
              <ViewPanel
                key={item.id}
                api={api}
                fields={fields}
                open={openResult}
                item={item}
                update={(v) => {
                  if (renderedAt === navigation.current) showObject(v, false);
                }}
              />
            )}
            {item.kind === "collection" || item.kind === "view" ? (
              <details className="panel">
                <summary>物件屬性與標題</summary>
                {titleForm}
                <ObjectFields
                  open={openResult}
                  refresh={refreshFields}
                  key={item.id}
                  api={api}
                  fields={fields}
                  item={item}
                  update={updateItem}
                />
              </details>
            ) : (
              <>
                {titleForm}
                <ObjectFields
                  open={openResult}
                  refresh={refreshFields}
                  key={item.id}
                  api={api}
                  fields={fields}
                  item={item}
                  update={updateItem}
                />
              </>
            )}
            <details className="object-info">
              <summary>物件資訊</summary>
              <dl>
                <dt>Object ID</dt>
                <dd>
                  <code>{item.id}</code>
                </dd>
                <dt>版本</dt>
                <dd>{item.version}</dd>
              </dl>
            </details>
          </>
        )}
      </article>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<Session>();
  useEffect(() => {
    function checkWorkspace() {
      if (session && query().get("workspace") !== session.workspaceId) setSession(undefined);
    }
    window.addEventListener("popstate", checkWorkspace);
    return () => window.removeEventListener("popstate", checkWorkspace);
  }, [session]);
  return (
    <>
      <header>
        <span className="brand" lang="en">
          Klac
        </span>
        {session && (
          <div className="session">
            <span>{session.workspaceId}</span>
            <button className="secondary" onClick={() => setSession(undefined)}>
              離開
            </button>
          </div>
        )}
      </header>
      <main className={session ? "app-main" : "login-main"}>
        {session ? (
          <Workspace session={session} />
        ) : (
          <Connect
            onConnect={(next) => {
              if (query().get("workspace") !== next.workspaceId) setLocation(next.workspaceId);
              setSession(next);
            }}
          />
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
