// Optional acceptance run against a disposable database and a locally built Go API.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { chromium } from "playwright";
import { cli } from "./client";

const apiBinary = process.env.ZORID_API_BINARY;
if (!apiBinary || !process.env.ZORID_DATABASE_URL)
  throw Error("Set ZORID_API_BINARY and ZORID_DATABASE_URL to the test build and database");
const port = await new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.on("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const address = s.address();
    if (!address || typeof address === "string") throw Error("Missing port");
    s.close(() => resolve(address.port));
  });
});
const url = "http://127.0.0.1:" + port;
let child: ChildProcess | undefined;
async function start() {
  child = spawn(apiBinary!, ["serve"], {
    env: { ...process.env, ZORID_ADDR: "127.0.0.1:" + port },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("API exited during startup");
    try {
      await fetch(url);
      return;
    } catch {
      await Bun.sleep(50);
    }
  }
  throw Error("API failed to start");
}
async function stop() {
  const target = child;
  if (!target || target.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    target.once("exit", () => resolve());
    target.kill("SIGTERM");
  });
  child = undefined;
}
const note = cli("object", "create", "--title", "服務重啟驗收", "--key", crypto.randomUUID());
const browser = await chromium.launch();
try {
  await start();
  async function connected() {
    const ctx = await browser.newContext({ serviceWorkers: "block" });
    await ctx.route("**/v1/**", async (route) => {
      const upstream = new URL(route.request().url());
      const response = await route.fetch({ url: url + upstream.pathname + upstream.search });
      await route.fulfill({ response });
    });
    const p = await ctx.newPage();
    const web = new URL(process.env.ZORID_WEB_URL!);
    web.search = new URLSearchParams({ workspace: note.workspaceId, object: note.id }).toString();
    await p.goto(web.href);
    await p.getByLabel("存取權杖").fill(process.env.ZORID_USER_TOKEN!);
    await p.getByRole("button", { name: "進入工作空間" }).click();
    await p.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
    return { ctx, p };
  }
  const { p, ctx } = await connected();
  await p.getByRole("textbox", { name: "正文", exact: true }).click();
  await p.keyboard.insertText("研究問題");
  await p.keyboard.press("Enter");
  await p.keyboard.insertText("第二段摘要");
  const nodes = p.locator(".body-content > p[data-block-id]");
  await nodes.nth(1).waitFor();
  const expected = await nodes.evaluateAll((es) =>
    es.map((e) => ({ id: e.getAttribute("data-block-id"), text: e.textContent })),
  );
  assert.deepEqual(
    expected.map((e) => e.text),
    ["研究問題", "第二段摘要"],
  );
  // Wait for server-side acknowledgement independently of the browser's local draft.
  const blockUrl =
    url + "/v1/workspaces/" + note.workspaceId + "/objects/" + note.id + "/document/blocks/" + expected[1].id;
  let acknowledged = false;
  for (let i = 0; i < 60 && !acknowledged; i++) {
    const r = await fetch(blockUrl, { headers: { Authorization: "Bearer " + process.env.ZORID_AGENT_TOKEN } });
    acknowledged = r.ok && JSON.stringify(await r.json()).includes("第二段摘要");
    if (!acknowledged) await Bun.sleep(100);
  }
  assert.ok(acknowledged);
  await ctx.close();
  await stop();
  await start();
  const fresh = await connected();
  const restored = fresh.p.locator(".body-content > p[data-block-id]");
  await restored.nth(1).waitFor();
  assert.deepEqual(
    await restored.evaluateAll((es) =>
      es.map((e) => ({ id: e.getAttribute("data-block-id"), text: e.textContent })),
    ),
    expected,
  );
  console.log(
    "PASS: independent browser restored both paragraphs and their stable IDs after actual API process restart",
  );
} finally {
  await browser.close();
  await stop();
}
