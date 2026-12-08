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
