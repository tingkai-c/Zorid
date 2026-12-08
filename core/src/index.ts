export interface Session {
  workspaceId: string;
  token: string;
}

export interface WorkspaceObject {
  id: string;
  title: string;
  version: number;
  workspaceId: string;
  kind?: "document" | "collection" | "view" | "file";
  properties?: Record<string, PropertyValue>;
  propertyVersions?: Record<string, number>;
  collections?: string[];
  columns?: string[];
}
export type Scalar = string | number | boolean;
export type PropertyValue = Scalar | Scalar[] | null;
export type ValueType = "text" | "date" | "number" | "reference" | "boolean";
export interface PropertyDefinition {
  id: string;
  name: string;
  valueType: ValueType;
  multiple: boolean;
  version: number;
}
export interface Query {
  titleContains?: string;
  collectionId?: string;
  kind?: WorkspaceObject["kind"];
  filters?: { propertyId: string; op: "eq" | "contains" | "gte" | "lte"; value: Scalar }[];
  sort?: { propertyId: string; direction: "asc" | "desc" }[];
}
export interface ObjectPage {
  items: WorkspaceObject[];
  nextOffset: number | null;
}
export type Layout = "table" | "list";
export interface SavedView extends WorkspaceObject {
  kind: "view";
  query: Query;
  layout: Layout;
}
export interface ObjectPatch {
  version: number;
  properties?: Record<string, PropertyValue>;
  columns?: string[];
  collections?: string[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function objectApi(session: Session, transport: typeof fetch = fetch) {
  const root = `/v1/workspaces/${encodeURIComponent(session.workspaceId)}`;
  async function request<T = WorkspaceObject>(
    path: string,
    method: string,
    body?: object,
    key?: string,
    signal?: AbortSignal,
  ) {
    const headers: Record<string, string> = { Authorization: `Bearer ${session.token}` };
    if (body) headers["Content-Type"] = "application/json";
    if (key) headers["Idempotency-Key"] = key;
    const response = await transport(root + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(
        response.status,
        payload?.error?.code || "request_failed",
        payload?.error?.message || `HTTP ${response.status}`,
      );
    }
    return (await response.json()) as T;
  }
  return {
    create: (title: string, key: string) => request("/objects", "POST", { title }, key),
    get: (id: string, signal?: AbortSignal) =>
      request("/objects/" + encodeURIComponent(id), "GET", undefined, undefined, signal),
    update: (id: string, title: string, version: number, key: string) =>
      request("/objects/" + encodeURIComponent(id), "PATCH", { title, version }, key),
    fields: (signal?: AbortSignal) =>
      request<{ items: PropertyDefinition[] }>("/properties", "GET", undefined, undefined, signal),
    defineField: (name: string, valueType: ValueType, multiple: boolean, key: string) =>
      request<PropertyDefinition>("/properties", "POST", { name, valueType, multiple }, key),
    renameField: (field: PropertyDefinition, name: string, key: string) =>
      request<PropertyDefinition>(
        "/properties/" + encodeURIComponent(field.id),
        "PATCH",
        { name, version: field.version },
        key,
      ),
    patch: (id: string, patch: ObjectPatch, key: string, signal?: AbortSignal) =>
      request("/objects/" + encodeURIComponent(id), "PATCH", patch, key, signal),
    createCollection: (title: string, key: string) =>
      request("/objects", "POST", { title, kind: "collection" }, key),
    query: (query: Query, limit = 25, offset = 0, signal?: AbortSignal) =>
      request<ObjectPage>("/query", "POST", { query, limit, offset }, undefined, signal),
    createView: (title: string, query: Query, layout: Layout, key: string, columns: string[] = []) =>
      request<SavedView>("/views", "POST", { title, query, layout, columns }, key),
    view: (id: string, signal?: AbortSignal) =>
      request<SavedView>("/views/" + encodeURIComponent(id), "GET", undefined, undefined, signal),
    updateView: (
      id: string,
      title: string,
      query: Query,
      layout: Layout,
      version: number,
      key: string,
      columns: string[] = [],
    ) =>
      request<SavedView>(
        "/views/" + encodeURIComponent(id),
        "PATCH",
        { title, query, layout, columns, version },
        key,
      ),
    runView: (id: string, limit = 25, offset = 0, signal?: AbortSignal, titleFilter?:string) =>
      request<ObjectPage>(
        "/views/" + encodeURIComponent(id) + "/run",
        "POST",
        { limit, offset, ...(titleFilter && { titleFilter }) },
        undefined,
        signal,
      ),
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

export type WorkspaceApi = ReturnType<typeof objectApi>;
