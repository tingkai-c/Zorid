/** A workspace-scoped address. Page numbers are one-based and pin an immutable version. */
export interface SourceRef {
  workspaceId: string;
  objectId: string;
  versionId?: string;
  page?: number;
  blockId?: string;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);

export function isSourceRef(value: unknown): value is SourceRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as Partial<SourceRef>;
  return typeof ref.workspaceId === "string" && !!ref.workspaceId.trim() && !ref.workspaceId.includes("/")
    && validId(ref.objectId)
    && (ref.versionId === undefined || validId(ref.versionId))
    && (ref.blockId === undefined || (validId(ref.blockId) && ref.versionId === undefined))
    && (ref.page === undefined || (ref.versionId !== undefined && Number.isSafeInteger(ref.page) && ref.page > 0));
}

export function sourceHref(ref: SourceRef): string {
  if (!isSourceRef(ref)) throw new TypeError("Invalid source reference");
  const params = new URLSearchParams({ workspace: ref.workspaceId, object: ref.objectId, source: "1" });
  if (ref.versionId) params.set("version", ref.versionId);
  if (ref.page) params.set("page", String(ref.page));
  if (ref.blockId) params.set("block", ref.blockId);
  return "/?" + params;
}

/** Accept only internal object URLs. Never reinterpret a bad locator as the latest version. */
export function parseSource(href: string, origin = globalThis.location?.origin ?? "http://localhost"): SourceRef | null {
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  if (url.origin !== origin || url.username || url.password || url.pathname !== "/" || url.hash) return null;
  const params = url.searchParams;
  for (const key of ["workspace", "object", "version", "page", "block", "source"]) {
    if (params.getAll(key).length > 1) return null;
  }
  if (params.has("source") && params.get("source") !== "1") return null;
  const page = params.get("page");
  if (page !== null && !/^[1-9]\d*$/.test(page)) return null;
  const ref = {
    workspaceId: params.get("workspace"), objectId: params.get("object"),
    versionId: params.get("version") ?? undefined, blockId: params.get("block") ?? undefined,
    page: page === null ? undefined : Number(page),
  };
  return isSourceRef(ref) ? ref : null;
}
