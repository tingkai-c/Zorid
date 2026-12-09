import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";

import { cli, openObject, runWorkspaceCommand, type TestObject, workspace } from "./client";
import { digest, pdf } from "./file-fixtures";

type Block = { id: string; text: string; depth: number; source?: { objectId: string } };
type PublishedFile = TestObject & { currentVersion: { id: string; sha256: string } };
const key = () => crypto.randomUUID();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const editor = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const card = (page: Page) => editor(page).locator("[data-source-reference]");
const sourceLink = (page: Page) => card(page).getByRole("link");
const target = (page: Page, id: string) => editor(page).locator(`[data-block-id="${id}"]`);
const sync = (page: Page) => page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });

function blocks(objectId: string) {
  return cli<{ items: Block[] }>("block", "list", "--object", objectId).items;
}

async function matchBlock(objectId: string, description: string, matches: (items: Block[]) => boolean) {
  const deadline = Date.now() + 10_000;
  do {
    if (matches(blocks(objectId))) return;
    await Bun.sleep(100);
  } while (Date.now() < deadline);
  assert.fail(`${description} did not persist for ${objectId}: ${JSON.stringify(blocks(objectId))}`);
}

function href(objectId: string, extra?: Record<string, string>) {
  return `/?${new URLSearchParams({ workspace, object: objectId, source: "1", ...extra })}`;
}

async function choose(page: Page, name: string) {
  await page.keyboard.press("/");
  await page.getByRole("listbox", { name: "插入區塊" }).getByRole("option", { name, exact: true }).click();
}

async function embed(page: Page, source: string, fileTitle?: string) {
  await sync(page);
  await editor(page).click();
  await choose(page, "來源引用");
  if (fileTitle) {
    await button(page, "選取檔案").click();
    await card(page).getByLabel("搜尋檔案", { exact: true }).fill(fileTitle);
    await card(page).getByRole("button", { name: fileTitle, exact: true }).click();
  } else {
    await card(page).getByLabel("來源連結", { exact: true }).fill(source);
    await button(page, "插入來源").click();
  }
  await sourceLink(page).waitFor();
  const url = new URL((await sourceLink(page).getAttribute("href"))!, page.url());
  assert.equal(url.pathname + url.search, source);
}

async function openFileFromObjects(page: Page, file: PublishedFile) {
  await runWorkspaceCommand(page, "所有物件");
  const table = page.getByRole("table", { name: "物件列表" });
  const rows = table.locator("tr[data-object-id]");
  const row = table.locator(`tr[data-object-id="${file.id}"]`);
  await rows.first().waitFor();
  const next = button(page, "下一頁");
  while (!await row.count() && await next.isEnabled()) {
    const firstId = await rows.first().getAttribute("data-object-id");
    await next.click();
    await table.locator(`[data-object-id="${firstId}"]`).waitFor({ state: "detached" });
    await rows.first().waitFor();
  }
  await row.getByRole("link", { name: file.title, exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.get("object"), file.id);
}

async function assertOriginal(iframe: Locator, bytes: Buffer, expectedPage?: number) {
  await iframe.waitFor({ state: "attached" });
  const source = await iframe.getAttribute("src");
  assert.ok(source);
  const hash = new URLSearchParams(new URL(source).hash.slice(1));
  if (expectedPage !== undefined) assert.equal(hash.get("page"), String(expectedPage));
  const payload = await iframe.page().evaluate(async url => {
    const response = await fetch(url);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, source);
  assert.equal(digest(Buffer.from(payload)), digest(bytes));
}

async function screenshot(page: Page, file: string, pdfPaint = false) {
  const directory = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  // Wait for the native PDF viewer to draw into the iframe for the screenshot.
  if (pdfPaint) await Bun.sleep(750);
  await page.screenshot({ path: join(directory, file), animations: "disabled" });
}

async function copy(page: Page, name: string) {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await button(page, name).click();
  await page.waitForFunction(async () => Boolean(await navigator.clipboard.readText()));
  return new URL(await page.evaluate(() => navigator.clipboard.readText()));
}

async function verifyCachedSourceRequiresServer(browser: Browser, object: TestObject, source: URL, text: string) {
  const page = await openObject(browser, object);
  try {
    const content = editor(page).getByText(text, { exact: true });
    await content.waitFor();
    await sync(page);
    const endpoint = `/v1/workspaces/${encodeURIComponent(workspace)}/objects/${object.id}/document`;
    await page.route(url => url.pathname === endpoint, route => route.fulfill({
      status: 503,
      json: { error: { code: "unavailable", message: "Document service unavailable" } },
    }));
    const unavailable = page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.status() === 503);
    await page.reload();
    await unavailable;
    // A normal object link still reads the previously authorized local copy.
    await content.waitFor();
    await page.addInitScript(secret => {
      const observer = new MutationObserver(() => {
        if (document.body?.textContent?.includes(secret)) document.documentElement.dataset.cachedSourceVisible = "true";
      });
      observer.observe(document, { childList: true, characterData: true, subtree: true });
    }, text);
    await page.goto(source.toString());
    await page.locator('[data-body-sync="error"]').filter({ hasText: "Document service unavailable" }).waitFor();
    assert.equal(await content.count(), 0);
    assert.equal(await page.locator("[data-cached-source-visible], [data-source-target]").count(), 0);
  } finally {
    await page.close();
  }
}

async function unauthorized(browser: Browser, sources: URL[], secrets: string[]) {
  const token = process.env.ZORID_OTHER_WORKSPACE_TOKEN;
  if (!token) {
    console.log("SKIP: cross-workspace source check requires ZORID_OTHER_WORKSPACE_TOKEN");
    return;
  }
  for (const url of sources) {
    const page = await browser.newPage();
    try {
      const objectId = url.searchParams.get("object");
      const version = url.searchParams.get("version");
      const base = `/v1/workspaces/${encodeURIComponent(workspace)}`;
      const attempts = [
        `${base}/objects/${objectId}`,
        version ? `${base}/files/${objectId}/versions/${version}/content` : `${base}/objects/${objectId}/document`,
      ];
      for (const path of attempts) {
        const response = await fetch(new URL(path, process.env.ZORID_API_URL), {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(response.status, 403, `Authorization for ${path}`);
      }
      await page.goto(url.toString());
      await page.getByLabel("存取權杖").fill(token);
      const denied = page.waitForResponse(response =>
        new URL(response.url()).pathname === attempts[0] && response.status() === 403);
      await button(page, "進入工作空間").click();
      await denied;
      await page.getByText("無法開啟來源。請確認你有此工作空間及來源的存取權限。", { exact: true }).waitFor();
      assert.equal(await page.locator("iframe, [data-source-target]").count(), 0);
      for (const secret of secrets) assert.equal(await page.getByText(secret, { exact: true }).count(), 0);
    } finally {
      await page.close();
    }
  }
}

const browser = await chromium.launch({ channel: "chromium", headless: process.env.ZORID_HEADED !== "1" });
const directory = await mkdtemp(join(tmpdir(), "zorid-sources-"));
const options = { viewport: { width: 1440, height: 940 }, permissions: ["clipboard-read", "clipboard-write"] };
try {
  const suffix = key().slice(0, 8);
  const original = pdf("Intake Checklist", "Interview Schedule", "Interview Transcript - Original Page 3");
  const reordered = pdf("Interview Transcript - Moved to Page 1", "Intake Checklist", "Interview Schedule - New Page 3");
  const path = join(directory, `訪談原始資料 ${suffix}.pdf`);
  await writeFile(path, original);
  const file = cli<PublishedFile>("file", "upload", "--file", path, "--key", key());
  const noteA = cli("object", "create", "--title", `訪談筆記甲 ${suffix}`, "--key", key());
  const noteB = cli("object", "create", "--title", `訪談筆記乙 ${suffix}`, "--key", key());
  const firstNote = await openObject(browser, noteA, options);
  const secondNote = await openObject(browser, noteB, options);
  await embed(firstNote, href(file.id), file.title);
  await embed(secondNote, href(file.id));
  await matchBlock(noteA.id, "First PDF embed", items => items.some(item => item.source?.objectId === file.id));
  await matchBlock(noteB.id, "Second PDF embed", items => items.some(item => item.source?.objectId === file.id));

  for (const note of [firstNote, secondNote]) {
    await sourceLink(note).click();
    await assertOriginal(note.locator('iframe[title="PDF 預覽"]'), original);
    assert.equal(new URL(note.url()).searchParams.get("object"), file.id);
    await note.goBack();
    await sourceLink(note).waitFor();
  }

  await button(secondNote, "顯示 PDF 預覽").click();
  await assertOriginal(card(secondNote).locator('iframe[title="來源 PDF 預覽"]'), original);
  await screenshot(secondNote, "zorid-sources-embedded-pdf.png", true);
  const narrow = await openObject(browser, noteB, { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await button(narrow, "顯示 PDF 預覽").click();
  await assertOriginal(card(narrow).locator('iframe[title="來源 PDF 預覽"]'), original);
  assert.ok(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await screenshot(narrow, "zorid-sources-embedded-pdf-narrow.png", true);
  await narrow.close();
  await button(firstNote, "移除來源引用").click();
  await card(firstNote).waitFor({ state: "detached" });
  await matchBlock(noteA.id, "First PDF embed removal", items => !items.some(item => item.source?.objectId === file.id));
  await firstNote.reload();
  await sync(firstNote);
  assert.equal(await card(firstNote).count(), 0);
  await secondNote.reload();
  await sourceLink(secondNote).click();
  await assertOriginal(secondNote.locator('iframe[title="PDF 預覽"]'), original);
  await openFileFromObjects(secondNote, file);
  await assertOriginal(secondNote.locator('iframe[title="PDF 預覽"]'), original);
  assert.equal(await editor(secondNote).count(), 0);

  const summary = cli("object", "create", "--title", `摘要 ${suffix}`, "--key", key());
  const agentSource = { workspaceId: workspace, objectId: file.id, versionId: file.currentVersion.id, page: 3 };
  cli("block", "edit", "--id", summary.id, "--operation", "appendSource", "--source", JSON.stringify(agentSource), "--key", key());
  await writeFile(path, reordered);
  const separateFile = cli<PublishedFile>("file", "upload", "--file", path, "--key", key());
  assert.notEqual(separateFile.id, file.id);
  assert.equal(separateFile.currentVersion.sha256, digest(reordered));
  const summaryPage = await openObject(browser, summary, options);
  await sourceLink(summaryPage).click();
  const pinned = new URL(summaryPage.url());
  assert.equal(pinned.searchParams.get("version"), file.currentVersion.id);
  assert.equal(pinned.searchParams.get("page"), "3");
  assert.equal(await summaryPage.getByRole("spinbutton", { name: "PDF 頁碼" }).inputValue(), "3");
  await assertOriginal(summaryPage.locator('iframe[title="PDF 預覽"]'), original, 3);
  const copiedPdf = await copy(summaryPage, "複製來源連結");
  assert.equal(copiedPdf.pathname + copiedPdf.search, href(file.id, { version: file.currentVersion.id, page: "3" }));
  await screenshot(summaryPage, "zorid-sources-pinned-pdf-page-3.png", true);
  await summaryPage.getByRole("spinbutton", { name: "PDF 頁碼", exact: true }).fill("2");
  await button(summaryPage, "跳至頁面").click();
  await assertOriginal(summaryPage.locator('iframe[title="PDF 預覽"]'), original, 2);
  await openFileFromObjects(summaryPage, separateFile);
  await assertOriginal(summaryPage.locator('iframe[title="PDF 預覽"]'), reordered);

  const bodySource = cli("object", "create", "--title", `探索紀錄 ${suffix}`, "--key", key());
  const sourcePage = await openObject(browser, bodySource, options);
  await sync(sourcePage);
  await editor(sourcePage).click();
  await choose(sourcePage, "項目清單");
  await sourcePage.keyboard.insertText("訪談前準備");
  await sourcePage.keyboard.press("Enter");
  await sourcePage.keyboard.insertText("確認錄音同意");
  await sourcePage.keyboard.press("Tab");
  await sourcePage.keyboard.press("Enter");
  const secret = "巢狀來源原文";
  await sourcePage.keyboard.insertText(secret);
  await sourcePage.keyboard.press("Tab");
  const text = editor(sourcePage).locator("ul ul ul").getByText(secret, { exact: true });
  await text.waitFor();
  const id = await text.evaluate(element => element.closest("[data-block-id]")?.getAttribute("data-block-id"));
  assert.ok(id);
  await matchBlock(bodySource.id, "Nested block creation", items => items.some(item => item.id === id && item.text === secret));
  const before = blocks(bodySource.id).find(item => item.id === id)!;
  await text.click();
  await text.hover();
  await button(sourcePage, "區塊操作").click();
  const copiedBlock = await copy(sourcePage, "複製區塊連結");
  assert.equal(copiedBlock.pathname + copiedBlock.search, href(bodySource.id, { block: id }));
  const citation = await openObject(browser, noteA, options);
  await embed(citation, copiedBlock.pathname + copiedBlock.search);
  await sourceLink(citation).click();
  await citation.locator(`[data-block-id="${id}"][data-source-target]`).waitFor();
  await screenshot(citation, "zorid-sources-nested-block.png");

  await text.click();
  await sourcePage.keyboard.press("Shift+Tab");
  await matchBlock(bodySource.id, "Nested block outdent", items => items.some(item => item.id === id && item.depth < before.depth && item.text === secret));
  await citation.goBack();
  await sourceLink(citation).click();
  await citation.locator(`[data-block-id="${id}"][data-source-target]`).waitFor();
  await verifyCachedSourceRequiresServer(browser, bodySource, copiedBlock, secret);
  await unauthorized(browser, [copiedPdf, copiedBlock], [file.title, bodySource.title, secret]);
  const surviving = blocks(bodySource.id).find(item => item.text === "訪談前準備" && item.depth === 1);
  assert.ok(surviving);
  await target(sourcePage, id).getByText(secret, { exact: true }).click();
  await sourcePage.keyboard.press("Home");
  await sourcePage.keyboard.press("Backspace");
  await matchBlock(bodySource.id, "Target outdent to adjacent row", items => items.some(item => item.id === id && item.depth === 1));
  await target(sourcePage, id).evaluate(item => {
    function lastText(node: Node) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let last: Node | null = null;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (text.textContent?.trim()) last = text;
      }
      return last;
    }
    const previous = item.previousElementSibling && lastText(item.previousElementSibling);
    const current = lastText(item);
    if (!previous || !current) throw new Error("Expected adjacent list text");
    getSelection()?.setBaseAndExtent(previous, previous.textContent!.length, current, current.textContent!.length);
  });
  await sourcePage.keyboard.press("Backspace");
  await matchBlock(bodySource.id, "Nested block deletion", items =>
    !items.some(item => item.id === id) && items.some(item => item.id === surviving.id && item.text === surviving.text));
  await citation.goBack();
  await sourceLink(citation).click();
  await citation.getByText("找不到來源區塊。區塊可能已刪除。", { exact: true }).waitFor();
  await screenshot(citation, "zorid-sources-missing-block.png");

  console.log(`PASS: independent PDF embeds, original page 3 after a separate upload, nested block move/delete and source access · file=${file.id} block=${id}`);
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
