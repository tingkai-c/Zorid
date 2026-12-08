import { sessionActor, workspaceApi } from "../workspace-session";
import { ApiError, type PropertyDefinition, type Session, type WorkspaceObject } from "@zorid/core";

const sessionKey = "klac.workspace.session";
let database: Promise<IDBDatabase> | undefined;

export function restoreSession(): Session | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) ?? "null");
    if (typeof value?.workspaceId === "string" && typeof value.token === "string") return value;
  } catch {
    return undefined;
  }
}

export function rememberSession(session: Session) {
  try {
    sessionStorage.setItem(sessionKey, JSON.stringify(session));
  } catch {
    // This browser still supports opening a session for the lifetime of the page.
  }
}

export function forgetSession() {
  try {
    sessionStorage.removeItem(sessionKey);
  } catch {
    // Storage can be disabled by the browser.
  }
}

function openCache() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("klac-offline", 2);
    request.onupgradeneeded = () => {
      for (const name of ["objects", "documents", "fields", "propertyQueues"]) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });

  return database;
}

async function cacheScope(session: Session) {
  const actorId = sessionActor(session);
  if (actorId) return [actorId, session.workspaceId] as const;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(session.token));
  const actor = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [actor, session.workspaceId] as const;
}

export async function cacheKey(session: Session, objectId: string) {
  return JSON.stringify([...(await cacheScope(session)), objectId]);
}

export async function queuedObjectKeys(session: Session) {
  const prefix = JSON.stringify(await cacheScope(session)).slice(0, -1) + ",";
  const db = await openCache();
  return new Promise<string[]>((resolve, reject) => {
    const request = db.transaction("propertyQueues").objectStore("propertyQueues")
      .getAllKeys(IDBKeyRange.bound(prefix, prefix + "\uffff"));
    request.onsuccess = () => resolve(request.result as string[]);
    request.onerror = () => reject(request.error);
  });
}

/** Read or change a record in one transaction so simultaneous tabs cannot lose local edits. */
export async function cacheRecord<T>(
  name: "objects" | "documents" | "fields" | "propertyQueues",
  key: string,
  update?: (current: T | undefined) => T | undefined,
): Promise<T | undefined> {
  const db = await openCache();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, update ? "readwrite" : "readonly");
    const store = tx.objectStore(name);
    const request = store.get(key);
    let result: T | undefined;
    request.onsuccess = () => {
      try {
        const current = request.result as T | undefined;
        result = update ? update(current) : current;
        if (update) {
          if (result === undefined) store.delete(key);
          else store.put(result, key);
        }
      } catch (error) {
        reject(error);
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("本機儲存交易已中止。"));
  });
}

export function connectionUnavailable(error: unknown) {
  return error instanceof TypeError ||
    (error instanceof ApiError && error.status >= 500) ||
    (error instanceof DOMException && error.name === "TimeoutError");
}

export function accessDenied(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

export async function cacheObject(session: Session, item: WorkspaceObject) {
  await cacheRecord<WorkspaceObject>("objects", await cacheKey(session, item.id), (cached) =>
    !cached || cached.version <= item.version ? item : cached,
  );
}

export async function cachedFields(session: Session) {
  const cacheId = () => cacheKey(session, "");
  let fields: { items: PropertyDefinition[] };
  try {
    fields = await workspaceApi(session).fields(AbortSignal.timeout(5_000));
  } catch (error) {
    if (accessDenied(error)) {
      await cacheId().then((key) => cacheRecord("fields", key, () => undefined)).catch(() => {});
    }
    if (!connectionUnavailable(error)) throw error;
    const cached = await cacheId()
      .then((key) => cacheRecord<typeof fields>("fields", key))
      .catch(() => undefined);
    if (cached) return cached;
    throw error;
  }
  await cacheId().then((key) => cacheRecord("fields", key, () => fields)).catch(() => {});
  return fields;
}

export async function cachedObject(session: Session, objectId: string, signal?: AbortSignal) {
  const cacheId = () => cacheKey(session, objectId);
  const requestSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(5_000)])
    : AbortSignal.timeout(5_000);
  let item: WorkspaceObject;
  try {
    item = await workspaceApi(session).get(objectId, requestSignal);
  } catch (error) {
    signal?.throwIfAborted();
    if (accessDenied(error)) {
      await cacheId().then((key) => cacheRecord("objects", key, () => undefined)).catch(() => {});
    }
    if (!connectionUnavailable(error)) throw error;
    const cached = await cacheId()
      .then((key) => cacheRecord<WorkspaceObject>("objects", key))
      .catch(() => undefined);
    signal?.throwIfAborted();
    if (cached) return cached;
    throw error;
  }
  await cacheObject(session, item).catch(() => {});
  signal?.throwIfAborted();
  return item;
}
