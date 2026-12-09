import { expect, test } from "bun:test";
import { ApiError, objectApi, operationKey } from "./index";

const session = { workspaceId: "my workspace", token: "test-only" };
const object = { id: "obj", title: "小林", workspaceId: session.workspaceId, version: 2 };

test("sends bearer auth and mutation preconditions to the public API", async () => {
  const calls: Array<[string, RequestInit]> = [];
  const api = objectApi(session, (async (url, init) => {
    calls.push([String(url), init!]);
    return Response.json(object);
  }) as typeof fetch);
  expect(await api.create("小林", "a")).toEqual(object);
  await api.get("obj");
  await api.update("obj", "新標題", 2, "b");
  expect(calls.map(([url]) => url)).toEqual([
    "/v1/workspaces/my%20workspace/objects",
    "/v1/workspaces/my%20workspace/objects/obj",
    "/v1/workspaces/my%20workspace/objects/obj",
  ]);
  expect(calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "PATCH"]);
  expect(new Headers(calls[0][1].headers).get("Authorization")).toBe("Bearer test-only");
  expect(new Headers(calls[0][1].headers).get("Idempotency-Key")).toBe("a");
  expect(new Headers(calls[2][1].headers).get("Idempotency-Key")).toBe("b");
  expect(JSON.parse(calls[2][1].body as string)).toEqual({ title: "新標題", version: 2 });
});

test("exposes version conflicts for draft recovery", async () => {
  const api = objectApi(session, (async () =>
    Response.json(
      { error: { code: "version_conflict", message: "Version changed" } },
      { status: 409 },
    )) as typeof fetch);
  const error = await api.update("obj", "草稿", 1, "c").catch((e) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error.status).toBe(409);
});

test("retries reuse an operation key only for identical mutations", () => {
  const key = operationKey();
  const first = key(["update", "obj", "小林", 1]);
  expect(key(["update", "obj", "小林", 1])).toBe(first);
  expect(key(["update", "obj", "小林", 2])).not.toBe(first);
});

test("preserves property identity across renames, filters, display columns and pagination", async () => {
  const requests: Array<{ path: string; method: string; body: unknown; key: string | null }> = [];
  const api = objectApi(session, (async (url, init) => {
    requests.push({
      path: String(url).split("/my%20workspace")[1],
      method: init!.method!,
      body: JSON.parse(String(init!.body)),
      key: new Headers(init!.headers).get("Idempotency-Key"),
    });
    return Response.json({});
  }) as typeof fetch);
  const field = { id: "field/a", name: "班級", valueType: "text", multiple: false, version: 3 } as const;
  const query = { filters: [{ propertyId: field.id, op: "eq" as const, value: "一班" }] };
  await api.renameField(field, "班別", "rename-key");
  await api.patch("person", { version: 2, properties: { [field.id]: "一班" } }, "patch-key");
  await api.query(query, 3, 6);
  await api.createView("同學", query, "table", "create-key", [field.id]);
  await api.runView("view/a", 3, 6);
  expect(requests).toEqual([
    { path: "/properties/field%2Fa", method: "PATCH", body: { name: "班別", version: 3 }, key: "rename-key" },
    {
      path: "/objects/person",
      method: "PATCH",
      body: { version: 2, properties: { [field.id]: "一班" } },
      key: "patch-key",
    },
    { path: "/query", method: "POST", body: { query, limit: 3, offset: 6 }, key: null },
    {
      path: "/views",
      method: "POST",
      body: { title: "同學", query, layout: "table", columns: [field.id] },
      key: "create-key",
    },
    { path: "/views/view%2Fa/run", method: "POST", body: { limit: 3, offset: 6 }, key: null },
  ]);
});

test("uploads original bytes and downloads a pinned version with workspace credentials", async () => {
  const file = new File(["abc"], "筆記 1", {type: ""});
  const paths: string[] = [];
  const api = objectApi(session, (async (url, init) => {
    paths.push(String(url));
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer test-only");
    if (init?.method === "POST") {
      expect(headers.get("X-Zorid-Filename")).toBe(encodeURIComponent(file.name));
      expect(headers.get("X-Klac-Filename")).toBe(headers.get("X-Zorid-Filename"));
      expect(headers.get("X-Klac-SHA256")).toBe(headers.get("X-Zorid-SHA256"));
      expect(headers.get("X-Zorid-SHA256")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
      expect(headers.get("Content-Type")).toBe("application/octet-stream");
      expect(headers.get("Idempotency-Key")).toBe("retry");
      expect(await new Response(init.body).text()).toBe("abc");
      return Response.json({ id: "a/b" });
    }
    if (String(url).includes("?version=")) return Response.json({ currentVersion: { id: "v/1" } });
    return new Response(file);
  }) as typeof fetch);
  await api.uploadFile(file, "retry");
  expect((await api.getFile("a/b", undefined, "v/1")).currentVersion?.id).toBe("v/1");
  expect(await (await api.downloadFile("a/b")).text()).toBe("abc");
  expect(await (await api.downloadFile("a/b", "v/1")).text()).toBe("abc");
  expect(paths.map(path => path.replace("/v1/workspaces/my%20workspace", ""))).toEqual([
    "/files", "/files/a%2Fb?version=v%2F1", "/files/a%2Fb/content", "/files/a%2Fb/versions/v%2F1/content",
  ]);
});

test("scopes comment threads and retry keys to their object", async () => {
  const calls: Array<{ path: string; method?: string; body?: unknown; key: string | null }> = [];
  const api = objectApi(session, (async (url, init) => {
    calls.push({
      path: String(url),
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      key: new Headers(init?.headers).get("Idempotency-Key"),
    });
    return Response.json(init?.method === "GET" ? { threads: [] } : { id: "thread/1", comments: [] });
  }) as typeof fetch);
  const anchor = { start: "start", end: "end", quote: "選取文字" };
  expect(await api.listCommentThreads("obj/1")).toEqual({ threads: [] });
  const thread = await api.createCommentThread("obj/1", { body: "小林", anchor }, "create");
  await api.replyToCommentThread("obj/1", thread.id, { body: "收到" }, "reply");
  const path = "/v1/workspaces/my%20workspace/objects/obj%2F1/comment-threads";
  expect(calls).toEqual([
    { path, method: "GET", key: null },
    { path, method: "POST", body: { body: "小林", anchor }, key: "create" },
    { path: path + "/thread%2F1/replies", method: "POST", body: { body: "收到" }, key: "reply" },
  ]);
});
