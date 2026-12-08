export interface Session {
  workspaceId: string;
  token: string;
}

export interface WorkspaceObject {
  id: string;
  title: string;
  version: number;
  workspaceId: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function objectApi(session: Session, transport: typeof fetch = fetch) {
  const root = `/v1/workspaces/${encodeURIComponent(session.workspaceId)}/objects`;
  async function request(path: string, method: string, body?: object, key?: string, signal?: AbortSignal) {
    const headers: Record<string, string> = { Authorization: `Bearer ${session.token}` };
    if (body) headers["Content-Type"] = "application/json";
    if (key) headers["Idempotency-Key"] = key;
    const response = await transport(root + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined, signal,
      redirect: "error", cache: "no-store",
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(response.status, payload?.error?.code || "request_failed",
        payload?.error?.message || `HTTP ${response.status}`);
    }
    return await response.json() as WorkspaceObject;
  }
  return {
    create: (title: string, key: string) => request("", "POST", { title }, key),
    get: (id: string, signal?: AbortSignal) => request("/" + encodeURIComponent(id), "GET", undefined, undefined, signal),
    update: (id: string, title: string, version: number, key: string) =>
      request("/" + encodeURIComponent(id), "PATCH", { title, version }, key),
  };
}

/** Keep the operation identity across retries, including a lost success response. */
export function operationKey() {
  let previous: { payload: string; key: string } | undefined;
  return (payload: readonly unknown[]) => {
    const serialized = JSON.stringify(payload);
    if (previous?.payload !== serialized) {
      previous = { payload: serialized, key: crypto.randomUUID() };
    }
    return previous.key;
  };
}
