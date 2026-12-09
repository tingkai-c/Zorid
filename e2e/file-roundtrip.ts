import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { connect as connectTCP } from "node:net";
import { connect as connectTLS } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";

import { cli, openObject, runWorkspaceCommand, workspace } from "./client";
import { digest, pdf } from "./file-fixtures";

type FileVersion = { id: string; filename: string; sha256: string };
type FileObject = { id: string; workspaceId: string; title: string; version: number; currentVersion: FileVersion };

function files() {
  return cli<{ items: { id: string }[] }>("file", "list").items;
}

async function dropFile(page: Page, name: string, type: string, bytes: Buffer) {
  const area = page.locator("article").first();
  const transfer = await page.evaluateHandle(({ name, type, bytes }) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], name, { type }));
    return data;
  }, { name, type, bytes: Array.from(bytes) });
  try {
    await area.dispatchEvent("dragenter", { dataTransfer: transfer });
    await area.dispatchEvent("dragover", { dataTransfer: transfer });
    await area.dispatchEvent("drop", { dataTransfer: transfer });
  } finally {
    await transfer.dispose();
  }
}

async function assertPreview(page: Page, bytes: Buffer) {
  const preview = page.locator('iframe[title="PDF 預覽"]');
  await preview.waitFor();
  const source = await preview.getAttribute("src");
  assert.ok(source);
  const payload = await page.evaluate(async url => {
    const response = await fetch(url);
    return { type: response.headers.get("content-type"), bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
  }, source);
  assert.equal(payload.type, "application/pdf");
  assert.equal(digest(Buffer.from(payload.bytes)), digest(bytes));
}

async function assertBrowserDownload(page: Page, filename: string, bytes: Buffer) {
  const downloadReady = page.waitForEvent("download");
  await page.getByRole("button", { name: "下載原檔", exact: true }).click();
  const download = await downloadReady;
  assert.equal(download.suggestedFilename(), filename);
  assert.equal(digest(await readFile(await download.path())), digest(bytes));
}

async function capture(page: Page, filename: string, preview?: "full-page" | "viewport") {
  const directory = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  // Chrome draws its embedded PDF outside the page DOM. Give the viewer time to paint for capture.
  if (preview) await Bun.sleep(750);
  await page.screenshot({ path: join(directory, filename), animations: "disabled", fullPage: preview === "full-page" });
}

function interruptUpload(url: URL, headers: Record<string, string>, bytes: Buffer) {
  return new Promise<void>((resolve, reject) => {
    const secure = url.protocol === "https:";
    const options = { host: url.hostname, port: Number(url.port || (secure ? 443 : 80)) };
    const socket = secure ? connectTLS({ ...options, servername: url.hostname }) : connectTCP(options);
    socket.once(secure ? "secureConnect" : "connect", () => {
      const requestHeaders = [
        `POST ${url.pathname} HTTP/1.1`,
        `Host: ${url.host}`,
        `Content-Length: ${bytes.length}`,
        "Connection: close",
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
        "", "",
      ].join("\r\n");
      socket.write(Buffer.concat([Buffer.from(requestHeaders), bytes.subarray(0, bytes.length / 2)]), () => {
        if (!socket.destroyed) {
          socket.destroy();
          resolve();
        }
      });
    });
    socket.on("error", reject);
    socket.once("close", () => reject(new Error("Connection closed before sending the partial upload")));
    socket.setTimeout(5_000, () => socket.destroy(new Error("Interrupted upload timed out")));
  });
}

async function verifyUploadRecovery(filename: string, bytes: Buffer) {
  const url = new URL(`/v1/workspaces/${encodeURIComponent(workspace)}/files`, process.env.ZORID_API_URL);
  const headers = {
    Authorization: `Bearer ${process.env.ZORID_AGENT_TOKEN}`,
    "Content-Type": "application/octet-stream",
    "X-Zorid-Filename": encodeURIComponent(filename),
    "X-Zorid-SHA256": digest(bytes),
    "Idempotency-Key": crypto.randomUUID(),
  };
  const before = new Set(files().map(file => file.id));
  const newFiles = () => files().filter(file => !before.has(file.id)).map(file => file.id);
  await interruptUpload(url, headers, bytes);
  assert.deepEqual(newFiles(), []);
  const badDigest = await fetch(url, {
    method: "POST",
    headers: { ...headers, "X-Zorid-SHA256": "0".repeat(64) },
    body: bytes,
  });
  assert.equal(badDigest.status, 400);
  assert.match(await badDigest.text(), /checksum_mismatch/);
  assert.deepEqual(newFiles(), []);
  const retry = async () => {
    const result = await fetch(url, { method: "POST", headers, body: bytes });
    assert.ok(result.ok, `Upload returned ${result.status}`);
    return await result.json() as FileObject;
  };
  const published = await retry();
  assert.deepEqual(await retry(), published);
  assert.deepEqual(newFiles(), [published.id]);
  assert.deepEqual(cli<FileObject>("file", "get", "--id", published.id), published);
}

async function verifyWorkspaceIsolation(file: FileObject) {
  const token = process.env.ZORID_OTHER_WORKSPACE_TOKEN;
  if (!token) {
    console.log("SKIP: cross-workspace credential check requires ZORID_OTHER_WORKSPACE_TOKEN");
    return;
  }
  const base = `/v1/workspaces/${encodeURIComponent(workspace)}/files/${file.id}`;
  for (const path of ["/content", `/versions/${file.currentVersion.id}/content`]) {
    const response = await fetch(new URL(base + path, process.env.ZORID_API_URL), {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.ok([403, 404].includes(response.status), `Unexpected download status ${response.status}`);
    assert.doesNotMatch(await response.text(), /%PDF-1\.4/);
  }
}

const browser = await chromium.launch({ channel: "chromium", headless: process.env.ZORID_HEADED !== "1" });
const directory = await mkdtemp(join(tmpdir(), "zorid-files-"));
try {
  const suffix = crypto.randomUUID().slice(0, 8);
  const pdfName = `研究原稿 ${suffix}.pdf`;
  const pdfBytes = pdf("Field Notes / First Edition");
  const secondName = `另一份原稿 ${suffix}.pdf`;
  const secondBytes = pdf("Independent file");
  const binaryName = `資料 ${suffix}.dat`;
  const binary = Buffer.from([0, 255, 34, 129, 10, 0, 42]);
  const anchor = cli("object", "create", "--title", `檔案驗收 ${suffix}`, "--key", crypto.randomUUID());
  const page = await openObject(browser, anchor, { viewport: { width: 1440, height: 900 } });
  const openObjects = () => runWorkspaceCommand(page, "所有物件");
  await dropFile(page, pdfName, "application/pdf", pdfBytes);
  await assertPreview(page, pdfBytes);
  const id = new URL(page.url()).searchParams.get("object");
  assert.ok(id && files().some(item => item.id === id));
  const file = cli<FileObject>("file", "get", "--id", id);
  assert.equal(file.workspaceId, workspace);
  assert.equal(file.currentVersion.sha256, digest(pdfBytes));
  assert.equal(await page.getByRole("textbox", { name: "正文", exact: true }).count(), 0);
  assert.equal(await page.getByRole("combobox", { name: "檔案版本", exact: true }).count(), 0);
  await capture(page, "zorid-files-pdf-desktop.png", "viewport");

  await openObjects();
  const objects = page.getByRole("tabpanel").getByRole("article");
  await objects.getByRole("link", { name: anchor.title, exact: true }).waitFor();
  const pdfEntry = objects.getByRole("link", { name: pdfName, exact: true });
  await pdfEntry.hover();
  assert.equal(await pdfEntry.evaluate(element => getComputedStyle(element).cursor), "pointer");
  await pdfEntry.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.ok(await pdfEntry.evaluate(element => element.matches(":focus-visible")));
  await capture(page, "zorid-files-objects-desktop.png");
  await pdfEntry.press("Enter");
  await assertPreview(page, pdfBytes);
  await assertBrowserDownload(page, pdfName, pdfBytes);

  await openObjects();
  const uploadRoute = `**/v1/workspaces/${encodeURIComponent(workspace)}/files`;
  await page.route(uploadRoute, route => route.abort("connectionreset"), { times: 1 });
  await dropFile(page, binaryName, "application/octet-stream", binary);
  const retry = page.getByRole("button", { name: "重試上傳", exact: true });
  await retry.waitFor();
  assert.equal(await objects.getByRole("link", { name: binaryName, exact: true }).count(), 0);
  await retry.click();
  await page.getByRole("heading", { name: binaryName, exact: true }).waitFor();
  assert.equal(await page.locator('iframe[title="PDF 預覽"]').count(), 0);
  await assertBrowserDownload(page, binaryName, binary);

  await openObjects();
  const chooserReady = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "匯入檔案", exact: true }).click();
  await (await chooserReady).setFiles({ name: secondName, mimeType: "application/pdf", buffer: secondBytes });
  await assertPreview(page, secondBytes);
  assert.notEqual(new URL(page.url()).searchParams.get("object"), file.id);
  const defaultPath = join(directory, "original.pdf");
  const pinnedPath = join(directory, "pinned.pdf");
  cli("file", "download", "--id", file.id, "--out", defaultPath);
  cli("file", "download", "--id", file.id, "--version", file.currentVersion.id, "--out", pinnedPath);
  assert.equal(digest(await readFile(defaultPath)), digest(pdfBytes));
  assert.equal(digest(await readFile(pinnedPath)), digest(pdfBytes));

  const mobile = await openObject(browser, file, { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await assertPreview(mobile, pdfBytes);
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(mobile, "zorid-files-pdf-mobile.png", "viewport");
  await verifyUploadRecovery(`重試 ${suffix}.bin`, binary);
  await verifyWorkspaceIsolation(file);
  console.log(`PASS: PDF drop, mixed object listing, file picker, binary download, upload recovery and exact source downloads · file=${file.id}`);
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
