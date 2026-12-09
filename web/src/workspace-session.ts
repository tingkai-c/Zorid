import { ApiError, objectApi, type Session } from "@zorid/core";
import { createAuthClient } from "better-auth/client";
import { nativeErrorCode, type NativeAuth } from "./native-auth";
import { passkeyClient } from "@better-auth/passkey/client";

function createBrowserAuthClient() {
  return createAuthClient({ plugins: [passkeyClient()] });
}

let client: ReturnType<typeof createBrowserAuthClient> | undefined;

export function browserAuthClient() {
  // Better Auth requires an HTTP(S) origin. The Electron shell uses klac:.
  return client ??= createBrowserAuthClient();
}

export async function authRequest<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(5_000);
  const response = await fetch("/api/auth" + path, {
    cache: "no-store",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(body ? {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    } : undefined),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    throw new ApiError(response.status, result?.error ?? result?.code ?? "auth_error", "認證請求失敗。");
  }
  return result as T;
}

type Identity = { workspaceId: string; actorId: string };
type Access = { token: string; refreshAt: number };
function identityKey(native?: NativeAuth) {
  return native ? "zorid.workspace.native.identity" : "zorid.workspace.identity";
}

const browserSessions = new WeakMap<Session, {
  identity: Identity;
  native?: NativeAuth;
  persistent?: boolean;
  token: () => Promise<string>;
  close: () => void;
}>();

function forgetIdentity(native?: NativeAuth) {
  try { sessionStorage.removeItem(identityKey(native)); } catch { /* Optional browser storage. */ }
}

async function nativeJWT(native: NativeAuth) {
  try {
    return await native.getJWT();
  } catch (reason) {
    const code = nativeErrorCode(reason);
    if (code === "signed_out") return { token: "" };
    if (code === "network_error") throw new TypeError("無法連線至登入服務。");
    throw reason;
  }
}

async function loadAccess(native?: NativeAuth) {
  const { token, persistent } = native
    ? await nativeJWT(native)
    : await authRequest<{ token?: string; persistent?: boolean }>("/token");
  if (!token) throw new ApiError(401, "signed_out", "請重新登入。");
  const response = await fetch("/v1/me", {
    cache: "no-store",
    redirect: "error",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new ApiError(response.status, "workspace_identity", "無法確認工作空間身分。");
  const identity = await response.json() as Identity;
  if (!identity.actorId || !identity.workspaceId) throw new Error("無法確認工作空間身分。");

  // The API verifies the JWT. Read its expiration only to schedule refresh.
  const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { identity, persistent, access: { token, refreshAt: claims.exp * 1000 - 15_000 } };
}

export async function loadWorkspaceSession(onExpired: () => void, allowOffline = false, native?: NativeAuth): Promise<Session> {
  let identity: Identity;
  let access: Access | undefined;
  let persistent: boolean | undefined;
  try {
    ({ identity, access, persistent } = await loadAccess(native));
    try { sessionStorage.setItem(identityKey(native), JSON.stringify(identity)); } catch { /* Optional browser storage. */ }
  } catch (reason) {
    if (signedOut(reason)) forgetIdentity(native);
    if (!allowOffline || navigator.onLine || !(reason instanceof TypeError)) throw reason;
    try { identity = JSON.parse(sessionStorage.getItem(identityKey(native)) ?? "null"); } catch { throw reason; }
    if (typeof identity?.actorId !== "string" || typeof identity.workspaceId !== "string") throw reason;
  }

  // Keep the same session object when refreshing so editor and sync state remain mounted.
  const session: Session = { workspaceId: identity.workspaceId, token: "" };
  let closed = false;
  let refreshing: Promise<string> | undefined;
  browserSessions.set(session, {
    identity,
    native,
    persistent,
    close: () => { closed = true; access = undefined; },
    token: async () => {
      if (closed) throw new DOMException("工作空間已關閉。", "AbortError");
      if (access && Date.now() < access.refreshAt) return access.token;
      refreshing ??= loadAccess(native).then(next => {
        if (closed) throw new DOMException("工作空間已關閉。", "AbortError");
        if (next.identity.actorId !== identity.actorId || next.identity.workspaceId !== identity.workspaceId) {
          throw new ApiError(401, "identity_changed", "登入身分已變更。");
        }
        access = next.access;
        return access.token;
      }).catch(reason => {
        if (!closed && signedOut(reason)) {
          forgetIdentity(native);
          onExpired();
        }
        throw reason;
      }).finally(() => { refreshing = undefined; });
      return refreshing;
    },
  });
  return session;
}

export function signedOut(reason: unknown) {
  return reason instanceof ApiError && [401, 403].includes(reason.status);
}

export function sessionActor(session: Session) {
  return browserSessions.get(session)?.identity.actorId;
}

export function isNativeSession(session: Session) {
  return Boolean(browserSessions.get(session)?.native);
}

export function isTemporaryNativeSession(session: Session) {
  return isNativeSession(session) && browserSessions.get(session)?.persistent === false;
}

export async function signOutWorkspace(session: Session) {
  const browserSession = browserSessions.get(session);
  if (!browserSession) return;
  if (browserSession.native) await browserSession.native.signOut();
  else await authRequest("/sign-out", {});
  browserSession.close();
  forgetIdentity(browserSession.native);
}

export function workspaceFetch(session: Session): typeof fetch {
  const browserSession = browserSessions.get(session);
  if (!browserSession) return fetch;
  return async (path, init) => {
    init?.signal?.throwIfAborted();
    const token = await browserSession.token();
    init?.signal?.throwIfAborted();
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(path, { ...init, headers });
  };
}

export function workspaceApi(session: Session) {
  return objectApi(session, workspaceFetch(session));
}
