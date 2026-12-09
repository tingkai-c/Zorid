import type { SourceRef } from "./source";

export interface Session {
  workspaceId: string;
  token: string;
}

export interface CommentAnchor {
  start: string;
  end: string;
  quote: string;
}

export interface Comment {
  id: string;
  authorId: string;
  body: string;
  createdAt: string;
}

export interface CommentThread {
  id: string;
  anchor?: CommentAnchor;
  comments: Comment[];
}

export type ObjectIcon =
  | { kind: "emoji" | "lucide"; value: string }
  | { kind: "image"; fileId: string; versionId: string };

export interface WorkspaceObject {
  id: string;
  title: string;
  version: number;
  workspaceId: string;
  kind?: "document" | "collection" | "view" | "file";
  icon?: ObjectIcon;
  properties?: Record<string, PropertyValue>;
  propertyVersions?: Record<string, number>;
  collections?: string[];
  columns?: string[];
}

export interface SearchMatch {
  title: string;
  text: string;
  kind: "title" | "block" | "page";
  objectKind: NonNullable<WorkspaceObject["kind"]>;
  source: SourceRef;
}

export interface SearchResponse {
  items: SearchMatch[];
  semanticAvailable: boolean;
}

export interface IndexJob {
  id: string;
  objectId: string;
  title: string;
  kind: "document" | "file";
  versionId?: string;
  state: "pending" | "running" | "failed" | "completed";
  attempts: number;
  availableAt: string;
  updatedAt: string;
  lastError?: string;
}

export interface IndexJobPage {
  items: IndexJob[];
  nextOffset: number | null;
}
export interface FileVersion {
  id: string;
  sequence: number;
  createdAt: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
}

export interface FileRecord {
  id: string;
  workspaceId: string;
  title: string;
  version: number;
  currentVersion: FileVersion | null;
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
  groupBy?: string;
}
export interface ObjectPatch {
  icon?: ObjectIcon | null;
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
  async function send(path: string, init: RequestInit) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${session.token}`);
    const response = await transport(root + path, {
      ...init, headers, redirect: "error", cache: "no-store",
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(
        response.status,
        payload?.error?.code || "request_failed",
        payload?.error?.message || `HTTP ${response.status}`,
      );
    }
    return response;
  }
  async function request<T = WorkspaceObject>(
    path: string, method: string, body?: object, key?: string, signal?: AbortSignal,
  ) {
    const headers = new Headers();
    if (body) headers.set("Content-Type", "application/json");
    if (key) headers.set("Idempotency-Key", key);
    const response = await send(path, {
      method, headers, body: body ? JSON.stringify(body) : undefined, signal,
    });
    return (await response.json()) as T;
  }
  const commentThreadsPath = (id: string) => `/objects/${encodeURIComponent(id)}/comment-threads`;
  return {
    listCommentThreads: (id: string, signal?: AbortSignal) =>
      request<{ threads: CommentThread[] }>(commentThreadsPath(id), "GET", undefined, undefined, signal),
    createCommentThread: (id: string, input: { body: string; anchor?: CommentAnchor }, key: string, signal?: AbortSignal) =>
      request<CommentThread>(commentThreadsPath(id), "POST", input, key, signal),
    replyToCommentThread: (id: string, threadId: string, input: { body: string }, key: string, signal?: AbortSignal) =>
      request<CommentThread>(
        `${commentThreadsPath(id)}/${encodeURIComponent(threadId)}/replies`, "POST", input, key, signal,
      ),
    search: (query: string, limit = 25, kind?: WorkspaceObject["kind"], signal?: AbortSignal) => {
      const params = new URLSearchParams({ q: query, limit: String(limit) });
      if (kind) params.set("kind", kind);
      return request<SearchResponse>("/search?" + params, "GET", undefined, undefined, signal);
    },
    indexJobs: (limit = 20, offset = 0, signal?: AbortSignal) => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      return request<IndexJobPage>("/search/jobs?" + params, "GET", undefined, undefined, signal);
    },
    retryIndexJob: (id: string, key: string, signal?: AbortSignal) =>
      request<IndexJob>("/search/jobs/" + encodeURIComponent(id) + "/retry", "POST", {}, key, signal),
    getBlock: (id: string, blockId: string, signal?: AbortSignal) =>
      request<{ block: { text: string; source?: SourceRef } }>(
        `/objects/${encodeURIComponent(id)}/document/blocks/${encodeURIComponent(blockId)}`,
        "GET", undefined, undefined, signal,
      ),
    getFile: (id: string, signal?: AbortSignal, versionId?: string) => {
      const params = versionId ? "?" + new URLSearchParams({ version: versionId }) : "";
      return request<FileRecord>(`/files/${encodeURIComponent(id)}${params}`, "GET", undefined, undefined, signal);
    },
    async uploadFile(file: File, key: string, signal?: AbortSignal): Promise<FileRecord> {
      signal?.throwIfAborted();
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      signal?.throwIfAborted();
      const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const filename = encodeURIComponent(file.name);
      const response = await send("/files", {
        method: "POST", body: file, signal,
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-Zorid-Filename": filename,
          "X-Klac-Filename": filename,
          "X-Zorid-SHA256": sha256,
          "X-Klac-SHA256": sha256,
          "Idempotency-Key": key,
        },
      });
      return await response.json() as FileRecord;
    },
    async downloadFile(id: string, versionId?: string, signal?: AbortSignal): Promise<Blob> {
      const versionPath = versionId ? `/versions/${encodeURIComponent(versionId)}` : "";
      const response = await send(`/files/${encodeURIComponent(id)}${versionPath}/content`, { method: "GET", signal });
      return response.blob();
    },
    create: (title: string, key: string, defaults?: Pick<ObjectPatch, "collections" | "properties">) =>
      request("/objects", "POST", { title, ...defaults }, key),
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
    createDatabase: (title: string, key: string) =>
      request<SavedView>("/databases", "POST", { title }, key),
    query: (query: Query, limit = 25, offset = 0, signal?: AbortSignal) =>
      request<ObjectPage>("/query", "POST", { query, limit, offset }, undefined, signal),
    createView: (title: string, query: Query, layout: Layout, key: string, columns: string[] = [], groupBy?: string | null) =>
      request<SavedView>("/views", "POST", { title, query, layout, columns, groupBy }, key),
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
      groupBy?: string | null,
    ) =>
      request<SavedView>(
        "/views/" + encodeURIComponent(id),
        "PATCH",
        { title, query, layout, columns, groupBy, version },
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
