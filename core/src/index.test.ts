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
  const api = objectApi(session, (async () => Response.json(
    { error: { code: "version_conflict", message: "Version changed" } }, { status: 409 },
  )) as typeof fetch);
  const error = await api.update("obj", "草稿", 1, "c").catch(e => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error.status).toBe(409);
});

test("retries reuse an operation key only for identical mutations", () => {
  const key = operationKey();
  const first = key(["update", "obj", "小林", 1]);
  expect(key(["update", "obj", "小林", 1])).toBe(first);
  expect(key(["update", "obj", "小林", 2])).not.toBe(first);
});
