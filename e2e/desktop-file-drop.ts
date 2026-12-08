import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { request as requestTLS } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { _electron, type Page } from "playwright";

import { cli, openObjectInPage, type TestObject, workspace } from "./client.ts";
import { digest, pdf } from "./file-fixtures.ts";

type FileVersion = { id: string; filename: string; sha256: string };
type FileObject = TestObject & { currentVersion: FileVersion };
type Block = { source?: { objectId: string; workspaceId: string; versionId?: string; page?: number } };

const directory = await mkdtemp(join(tmpdir(), "zorid-desktop-drop-"));
const desktop = fileURLToPath(new URL("../desktop/", import.meta.url));
const requireDesktop = createRequire(join(desktop, "package.json"));
const api = new URL(process.env.ZORID_API_URL!);
let offline = false;
let discardUploadResponse = false;
// Electron's main-process API relay is separate from the Chromium renderer's network.
const gateway = createServer((incoming, outgoing) => {
  if (offline) {
    incoming.socket.destroy();
    return;
  }
  const forward = api.protocol === "https:" ? requestTLS : request;
  const upstream = forward(new URL(incoming.url!, api), {
    method: incoming.method,
    headers: { ...incoming.headers, host: api.host },
  }, response => {
    if (discardUploadResponse && incoming.method === "POST" && incoming.url!.endsWith("/files")) {
      discardUploadResponse = false;
      response.resume();
      outgoing.writeHead(502);
      outgoing.end();
      return;
    }
    outgoing.writeHead(response.statusCode!, response.headers);
    response.pipe(outgoing);
  });
  upstream.on("error", () => outgoing.destroy());
  incoming.on("aborted", () => upstream.destroy());
  incoming.pipe(upstream);
});
const screenshots = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const preview = (page: Page) => page.locator('iframe[title="PDF 預覽"]');
const files = () => cli<{ items: FileObject[] }>("file", "list").items;
const versions = (id: string) => cli<{ items: FileVersion[] }>("file", "versions", "--id", id).items;

function objectId(page: Page) {
  return new URL(page.url()).searchParams.get("object");
}

function note(title: string) {
  return cli("object", "create", "--title", title, "--key", crypto.randomUUID());
}

async function navigate(page: Page, object: TestObject, home: string) {
  const url = new URL(home);
  url.search = new URLSearchParams({ workspace, object: object.id }).toString();
  await page.goto(url.href);
  await page.getByRole("heading", { name: object.title, exact: true }).waitFor();
}

async function capture(page: Page, name: string) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, `zorid-desktop-${name}.png`), animations: "disabled" });
}

async function assertPreview(page: Page, number: number) {
  const iframe = preview(page);
  await iframe.waitFor();
  const src = await iframe.getAttribute("src");
  assert.ok(src);
  assert.equal(new URLSearchParams(new URL(src).hash.slice(1)).get("page"), String(number));
  const isViewer = (frame: { url(): string }) => frame.url().startsWith("chrome-extension://");
  if (!page.frames().some(isViewer)) await page.waitForEvent("framenavigated", { predicate: isViewer });
}

async function assertOriginal(page: Page, original: Buffer, filename: string) {
  const id = objectId(page);
  assert.ok(id);
  const file = cli<FileObject>("file", "get", "--id", id);
  assert.equal(file.workspaceId, workspace);
  assert.equal(file.currentVersion.filename, filename);
  assert.equal(file.currentVersion.sha256, digest(original));
  assert.deepEqual(versions(id).map(version => version.id), [file.currentVersion.id]);
  const out = join(directory, `download-${id}.pdf`);
  cli("file", "download", "--id", id, "--version", file.currentVersion.id, "--out", out);
  assert.equal(digest(await readFile(out)), digest(original));
  return file;
}

try {
  await new Promise<void>((resolve, reject) => {
    gateway.once("error", reject);
    gateway.listen(0, "127.0.0.1", resolve);
  });
  const address = gateway.address();
  assert.ok(address && typeof address !== "string");
  const app = await _electron.launch({
    executablePath: process.env.ZORID_ELECTRON_BINARY ?? requireDesktop("electron"),
    args: [desktop, `--user-data-dir=${join(directory, "profile")}`],
    env: { ...process.env, ZORID_API_ORIGIN: `http://127.0.0.1:${address.port}` },
    timeout: 25_000,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForURL("klac://app/**");
    const home = page.url();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 880));
    await page.emulateMedia({ reducedMotion: "reduce" });
    const suffix = crypto.randomUUID().slice(0, 8);
    const first = note(`桌面研究筆記 ${suffix}`);
    const second = note(`另一份筆記 ${suffix}`);
    const original = pdf("Desktop import - Page 1", "Same source - Page 2");
    const path = join(directory, `研究原始檔 ${suffix}.pdf`);
    await writeFile(path, original);
    const before = new Set(files().map(file => file.id));
    await openObjectInPage(page, first);
    await page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });

    const input = await page.context().newCDPSession(page);
    async function drag(path: string, hover?: string) {
      const editor = page.getByRole("textbox", { name: "正文", exact: true });
      const box = await editor.boundingBox();
      assert.ok(box);
      const data = { items: [], files: [path], dragOperationsMask: 1 };
      const point = { x: box.x + Math.min(box.width / 2, 100), y: box.y + Math.min(box.height / 2, 30), data };
      for (const type of ["dragEnter", "dragOver"] as const) {
        await input.send("Input.dispatchDragEvent", { type, ...point });
      }
      if (hover) await capture(page, hover);
      await input.send("Input.dispatchDragEvent", { type: "drop", ...point });
    }

    await drag(path, "pdf-drag");
    await assertPreview(page, 1);
    const file = await assertOriginal(page, original, basename(path));
    assert.deepEqual(files().filter(item => !before.has(item.id)).map(item => item.id), [file.id]);
    assert.equal(app.windows().length, 1);

    await page.getByRole("spinbutton", { name: "PDF 頁碼", exact: true }).fill("2");
    await button(page, "跳至頁面").click();
    await assertPreview(page, 2);
    await button(page, "複製來源連結").click();
    await page.getByText("已複製來源連結。", { exact: true }).waitFor();
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    const source = new URL(copied);
    assert.equal(source.protocol, "klac:");
    assert.equal(source.searchParams.get("object"), file.id);
    assert.equal(source.searchParams.get("version"), file.currentVersion.id);
    assert.equal(source.searchParams.get("page"), "2");

    await page.getByRole("link", { name: "檔案庫", exact: true }).click();
    const entry = page.getByRole("article").getByRole("link", { name: basename(path), exact: true });
    await entry.hover();
    assert.equal(await entry.evaluate(element => getComputedStyle(element).cursor), "pointer");
    await capture(page, "pdf-library");
    await entry.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    assert.ok(await entry.evaluate(element => element.matches(":focus-visible")));
    await entry.press("Enter");
    await assertPreview(page, 1);
    assert.equal(objectId(page), file.id);
    await navigate(page, second, home);
    await page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
    await page.getByRole("textbox", { name: "正文", exact: true }).click();
    await page.keyboard.press("/");
    await page.getByRole("listbox", { name: "插入區塊" }).getByRole("option", { name: "來源引用", exact: true }).click();
    await page.getByLabel("來源連結", { exact: true }).fill(copied);
    await button(page, "插入來源").click();
    const reference = page.locator("[data-source-reference]").getByRole("link");
    await reference.waitFor();
    const deadline = Date.now() + 10_000;
    let persisted: Block["source"];
    do {
      persisted = cli<{ items: Block[] }>("block", "list", "--object", second.id).items.find(block => block.source)?.source;
      if (!persisted) await delay(100);
    } while (!persisted && Date.now() < deadline);
    assert.deepEqual(persisted, { workspaceId: workspace, objectId: file.id, versionId: file.currentVersion.id, page: 2 });
    await page.reload();
    await reference.click();
    await assertPreview(page, 2);
    assert.equal(objectId(page), file.id);
    assert.equal(new URL(page.url()).searchParams.get("version"), file.currentVersion.id);
    await preview(page).scrollIntoViewIfNeeded();
    // The native PDF viewer paints independently from the iframe's DOM.
    if (screenshots) await delay(750);
    await capture(page, "pdf-source-page-2");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 850));
    await page.waitForFunction(() => window.innerWidth <= 760);
    await preview(page).scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture(page, "pdf-source-narrow");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 880));

    await navigate(page, first, home);
    await page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
    const retryBytes = pdf("Desktop offline retry");
    const retryPath = join(directory, `離線研究稿 ${suffix}.pdf`);
    await writeFile(retryPath, retryBytes);
    before.add(file.id);
    offline = true;
    await page.context().setOffline(true);
    try {
      await page.waitForFunction(() => !navigator.onLine);
      await drag(retryPath);
      await button(page, "重試上傳").waitFor();
      assert.equal(objectId(page), first.id);
      assert.deepEqual(files().filter(item => !before.has(item.id)), []);
      await capture(page, "pdf-offline");
    } finally {
      offline = false;
      await page.context().setOffline(false);
    }
    // A successful save can lose its response. The next retry must reuse that upload.
    discardUploadResponse = true;
    await button(page, "重試上傳").click();
    await button(page, "重試上傳").waitFor();
    assert.equal(discardUploadResponse, false);
    const committed = files().filter(item => !before.has(item.id));
    assert.equal(committed.length, 1);
    await button(page, "重試上傳").click();
    await assertPreview(page, 1);
    const retried = await assertOriginal(page, retryBytes, basename(retryPath));
    assert.equal(retried.id, committed[0].id);
    assert.deepEqual(files().filter(item => !before.has(item.id)).map(item => item.id), [retried.id]);
    assert.equal(app.windows().length, 1);
    console.log(`PASS: Electron PDF drop, preview, library, pinned reference and offline retry · file=${file.id} · version=${file.currentVersion.id} · SHA-256=${file.currentVersion.sha256} · retry=${retried.id}`);
  } finally {
    await app.close();
  }
} finally {
  gateway.close();
  await rm(directory, { recursive: true, force: true });
}
