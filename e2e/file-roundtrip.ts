import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { connect as connectTCP } from "node:net";
import { connect as connectTLS } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";

import { cli, openObject, workspace } from "./client";

type FileVersion = { id: string; filename: string; sha256: string };
type FileObject = { id: string; workspaceId: string; title: string; version: number; currentVersion: FileVersion };
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function pdf(label: string) {
  const contents = `BT /F1 32 Tf 58 710 Td (${label}) Tj ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${contents.length} >>\nstream\n${contents}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let document = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = document.length;
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return Buffer.from(document + `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${document.length}\n%%EOF\n`);
}

function files() {
  return cli<{ items: { id: string }[] }>("file", "list").items;
}

async function dropFile(page: Page, name: string, type: string, bytes: Buffer) {
  const area = page.locator("[data-file-drop]");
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
  const directory = process.env.KLAC_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  // Chrome draws its embedded PDF outside the page DOM. Give the viewer time to paint for capture.
  if (preview) await Bun.sleep(750);
  await page.screenshot({ path: join(directory, filename), animations: "disabled", fullPage: preview === "full-page" });
}

async function assertNote(page: Page, file: FileObject) {
  const note = "原始檔案研究筆記";
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.click();
  await page.keyboard.insertText(note);
  const deadline = Date.now() + 10_000;
  let saved = false;
  do {
    const { items } = cli<{ items: { text: string }[] }>("block", "list", "--object", file.id);
    saved = items.some(block => block.text === note);
    if (!saved) await Bun.sleep(100);
  } while (!saved && Date.now() < deadline);
  assert.ok(saved, "File note did not persist to the API");
  await page.reload();
  await editor.getByText(note, { exact: true }).waitFor();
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
  const url = new URL(`/v1/workspaces/${encodeURIComponent(workspace)}/files`, process.env.KLAC_API_URL);
  const headers = {
    Authorization: `Bearer ${process.env.KLAC_AGENT_TOKEN}`,
    "Content-Type": "application/octet-stream",
    "X-Klac-Filename": encodeURIComponent(filename),
    "X-Klac-SHA256": digest(bytes),
    "Idempotency-Key": crypto.randomUUID(),
  };
  const before = new Set(files().map(file => file.id));
  const newFiles = () => files().filter(file => !before.has(file.id)).map(file => file.id);
  await interruptUpload(url, headers, bytes);
  assert.deepEqual(newFiles(), []);
  const badDigest = await fetch(url, {
    method: "POST",
    headers: { ...headers, "X-Klac-SHA256": "0".repeat(64) },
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
  const { items } = cli<{ items: FileVersion[] }>("file", "versions", "--id", published.id);
  assert.deepEqual(items.map(version => version.id), [published.currentVersion.id]);
}

async function verifyWorkspaceIsolation(file: FileObject, latest: FileObject) {
  const token = process.env.KLAC_OTHER_WORKSPACE_TOKEN;
  if (!token) {
    console.log("SKIP: cross-workspace credential check requires KLAC_OTHER_WORKSPACE_TOKEN");
    return;
  }
  const base = `/v1/workspaces/${encodeURIComponent(workspace)}/files/${file.id}`;
  for (const path of ["/content", `/versions/${file.currentVersion.id}/content`, `/versions/${latest.currentVersion.id}/content`]) {
    const response = await fetch(new URL(base + path, process.env.KLAC_API_URL), {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.ok([403, 404].includes(response.status), `Unexpected download status ${response.status}`);
    assert.doesNotMatch(await response.text(), /%PDF-1\.4/);
  }
}

const browser = await chromium.launch({ channel: "chromium", headless: process.env.KLAC_HEADED !== "1" });
const directory = await mkdtemp(join(tmpdir(), "klac-files-"));
try {
  const suffix = crypto.randomUUID().slice(0, 8);
  const pdfName = `研究原稿 ${suffix}.pdf`;
  const pdfBytes = pdf("Field Notes / First Edition");
  const updatedBytes = pdf("Field Notes / Second Edition");
  const agentBytes = pdf("Field Notes / Third Edition");
  const binaryName = `資料 ${suffix}.dat`;
  const binary = Buffer.from([0, 255, 34, 129, 10, 0, 42]);
  const anchor = cli("object", "create", "--title", `檔案驗收 ${suffix}`, "--key", crypto.randomUUID());
  const page = await openObject(browser, anchor, { viewport: { width: 1440, height: 900 } });
  const openLibrary = async () => {
    await page.getByRole("link", { name: "檔案庫", exact: true }).click();
    await page.locator("[data-file-drop]").waitFor();
  };
  await openLibrary();
  await dropFile(page, pdfName, "application/pdf", pdfBytes);
  const library = page.getByRole("article");
  const pdfEntry = library.getByRole("link", { name: pdfName, exact: true });
  await pdfEntry.waitFor();
  await pdfEntry.hover();
  assert.equal(await pdfEntry.evaluate(element => getComputedStyle(element).cursor), "pointer");
  await pdfEntry.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.ok(await pdfEntry.evaluate(element => element.matches(":focus-visible")));
  await capture(page, "klac-files-library-desktop.png");
  await pdfEntry.press("Enter");
  await assertPreview(page, pdfBytes);
  const id = new URL(page.url()).searchParams.get("object");
  assert.ok(id && files().some(item => item.id === id));
  const file = cli<FileObject>("file", "get", "--id", id);
  assert.equal(file.workspaceId, workspace);
  assert.equal(file.currentVersion.sha256, digest(pdfBytes));
  await openLibrary();
  await page.getByText(file.id, { exact: true }).waitFor();
  await pdfEntry.click();
  assert.equal(new URL(page.url()).searchParams.get("object"), file.id);
  await assertPreview(page, pdfBytes);
  await assertNote(page, file);
  await assertPreview(page, pdfBytes);
  await capture(page, "klac-files-pdf-desktop.png", "full-page");

  await openLibrary();
  const uploadRoute = `**/v1/workspaces/${encodeURIComponent(workspace)}/files`;
  await page.route(uploadRoute, route => route.abort("connectionreset"), { times: 1 });
  await dropFile(page, binaryName, "application/octet-stream", binary);
  const retry = page.getByRole("button", { name: "重試上傳", exact: true });
  await retry.waitFor();
  assert.equal(await library.getByRole("link", { name: binaryName, exact: true }).count(), 0);
  await retry.click();
  await library.getByRole("link", { name: binaryName, exact: true }).click();
  assert.equal(await page.locator('iframe[title="PDF 預覽"]').count(), 0);
  await assertBrowserDownload(page, binaryName, binary);

  await openLibrary();
  await pdfEntry.click();
  await assertPreview(page, pdfBytes);
  await page.locator("[data-file-drop] input[type=file]").setInputFiles({
    name: pdfName, mimeType: "application/pdf", buffer: updatedBytes,
  });
  const versions = page.getByRole("combobox", { name: /檔案版本/ });
  await versions.getByRole("option", { name: "第 2 版（最新）", exact: true }).waitFor({ state: "attached" });
  await assertPreview(page, updatedBytes);

  const versionPath = join(directory, pdfName);
  await writeFile(versionPath, agentBytes);
  const latest = cli<FileObject>("file", "upload", "--file", versionPath, "--id", file.id, "--key", crypto.randomUUID());
  assert.equal(latest.id, file.id);
  assert.notEqual(latest.currentVersion.id, file.currentVersion.id);
  assert.equal(latest.currentVersion.sha256, digest(agentBytes));
  await openLibrary();
  await pdfEntry.click();
  await assertPreview(page, agentBytes);
  await versions.selectOption(file.currentVersion.id);
  await assertPreview(page, pdfBytes);
  await assertBrowserDownload(page, pdfName, pdfBytes);

  const defaultPath = join(directory, "current.pdf");
  const pinnedPath = join(directory, "pinned.pdf");
  cli("file", "download", "--id", file.id, "--out", defaultPath);
  cli("file", "download", "--id", file.id, "--version", file.currentVersion.id, "--out", pinnedPath);
  assert.equal(digest(await readFile(defaultPath)), digest(agentBytes));
  assert.equal(digest(await readFile(pinnedPath)), digest(pdfBytes));

  const mobile = await openObject(browser, latest, { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await assertPreview(mobile, agentBytes);
  await capture(mobile, "klac-files-pdf-mobile.png", "viewport");
  await verifyUploadRecovery(`重試 ${suffix}.bin`, binary);
  await verifyWorkspaceIsolation(file, latest);
  console.log(`PASS: file library drop, PDF and notes, binary download, upload recovery and pinned versions · file=${file.id}`);
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
