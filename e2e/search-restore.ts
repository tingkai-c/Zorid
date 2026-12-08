import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import type { SearchResponse } from "../core/src/index";
import { parseSource, sourceHref, type SourceRef } from "../core/src/source";
import { cli, type TestObject, workspace } from "./client";
import { digest, pdf } from "./file-fixtures";

interface Block { id: string; text: string; depth: number }
interface FileVersion { id: string; sha256: string; sequence: number }
interface FileObject extends TestObject { currentVersion: FileVersion }
interface Fixture {
  note: TestObject;
  file: FileObject;
  latest: FileVersion;
  nested: Block;
  keywordBlock: Block;
  privateNote: TestObject;
}

const fixturePath = process.env.ZORID_RESTORE_FIXTURE!;
const base = new URL(process.env.ZORID_WEB_URL!);
const user = process.env.ZORID_USER_TOKEN!;
const agent = process.env.ZORID_AGENT_TOKEN!;
const otherWorkspace = process.env.ZORID_OTHER_WORKSPACE!;
const other = process.env.ZORID_OTHER_WORKSPACE_TOKEN!;
const titleQuery = "AST0417";
const blockQuery = "紫晶鐘擺";
const pdfQuery = "CAVERNPDF4151";
const semanticQuery = "校舍如何利用地底的恆溫過冬？";
const passage = "A geothermal heat pump uses the stable underground temperature to warm the school building in winter.";
const original = pdf("Cave study introduction", "Field equipment report", `Archive observation ${pdfQuery}`);
const updated = pdf("A new introductory survey", "Reordered field notes", "Final revised report");
const key = () => crypto.randomUUID();

function alternateCLI(token: string, target: string, ...args: string[]) {
  return Bun.spawnSync([process.env.ZORID_CLI!, ...args], {
    env: { ...process.env, ZORID_TOKEN: token, ZORID_WORKSPACE: target },
    stdout: "pipe", stderr: "pipe",
  });
}

async function eventually<T>(label: string, read: () => T | Promise<T>, accepts: (value: T) => boolean) {
  const deadline = Date.now() + 75_000;
  let value: T;
  do {
    value = await read();
    if (accepts(value)) return value;
    await Bun.sleep(750);
  } while (Date.now() < deadline);
  assert.fail(`${label} did not become ready: ${JSON.stringify(value)}`);
}

function url(target: string, object?: string) {
  const result = new URL(base);
  result.searchParams.set("workspace", target);
  if (object) result.searchParams.set("object", object);
  return result.href;
}

async function signIn(browser: Browser, address: string, token: string) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: "block" });
  page.setDefaultTimeout(15_000);
  await page.goto(address);
  await page.getByLabel("存取權杖").fill(token);
  await page.getByRole("button", { name: "進入工作空間", exact: true }).click();
  return page;
}

async function seed(browser: Browser): Promise<Fixture> {
  const privateResult = alternateCLI(other, otherWorkspace, "object", "create", "--title", "隔離工作空間標記", "--key", key());
  assert.equal(privateResult.exitCode, 0, privateResult.stderr.toString());
  const privateNote = JSON.parse(privateResult.stdout.toString()) as TestObject;
  const privatePage = await signIn(browser, url(otherWorkspace, privateNote.id), other);
  await privatePage.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
  await privatePage.getByRole("textbox", { name: "正文", exact: true }).click();
  const privateText = `${passage} ${blockQuery} ${pdfQuery}`;
  await privatePage.keyboard.insertText(privateText);
  await eventually("Private paragraph", () => {
    const result = alternateCLI(other, otherWorkspace, "block", "list", "--object", privateNote.id);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    return JSON.parse(result.stdout.toString()).items as Block[];
  }, items => items.some(item => item.text === privateText));
  await privatePage.close();

  const note = cli("object", "create", "--title", `地熱實驗 ${titleQuery}`, "--key", key());
  const page = await signIn(browser, url(workspace, note.id), agent);
  await page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.click();
  await page.keyboard.press("/");
  await page.getByRole("listbox", { name: "插入區塊" }).getByRole("option", { name: "項目清單", exact: true }).click();
  await page.keyboard.insertText(`設備測試 ${blockQuery}`);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(passage);
  await page.keyboard.press("Tab");
  const paragraph = editor.locator("ul ul").getByText(passage, { exact: true });
  const blockID = await paragraph.evaluate(node => node.closest("[data-block-id]")?.getAttribute("data-block-id"));
  assert.ok(blockID);
  const blocks = await eventually("Nested paragraph", () => cli<{ items: Block[] }>("block", "list", "--object", note.id).items,
    items => items.some(item => item.id === blockID && item.depth > 1 && item.text === passage));
  const nested = blocks.find(item => item.id === blockID)!;
  const keywordBlock = blocks.find(item => item.text === `設備測試 ${blockQuery}`);
  assert.ok(keywordBlock);
  await page.close();

  const path = join(dirname(fixturePath), "Field archives.pdf");
  await writeFile(path, original);
  const file = cli<FileObject>("file", "upload", "--file", path, "--key", key());
  assert.equal(file.currentVersion.sha256, digest(original));
  await writeFile(path, updated);
  const { currentVersion: latest } = cli<FileObject>("file", "upload", "--file", path, "--id", file.id, "--key", key());
  assert.equal(latest.sha256, digest(updated));
  assert.notEqual(latest.id, file.currentVersion.id);
  return { note, file, latest, nested, keywordBlock, privateNote };
}

function match(source: SourceRef, expected: SourceRef) {
  return source.workspaceId === expected.workspaceId && source.objectId === expected.objectId
    && source.blockId === expected.blockId && source.versionId === expected.versionId && source.page === expected.page;
}

function checkResults(response: SearchResponse, expected: { objectId: string; blockId?: string; versionId?: string; page?: number }, fixture: Fixture, semantic = false) {
  if (semantic) assert.equal(response.semanticAvailable, true, "Semantic search must use the configured model");
  const results = response.items.map(item => item.source);
  assert.ok(results.some(source => match(source, { workspaceId: workspace, ...expected })));
  assert.ok(results.every(source => source.workspaceId === workspace && source.objectId !== fixture.privateNote.id));
  assert.ok(response.items.every(item => !item.title.includes(fixture.privateNote.title) && !item.text.includes(fixture.privateNote.title)));
  assert.equal(new Set(results.map(sourceHref)).size, results.length);
}

async function verifyCLI(fixture: Fixture) {
  const { note, file, latest, nested, keywordBlock } = fixture;
  const expectedIds = [note.id, file.id].sort();
  const listing = cli<{ items: TestObject[]; nextOffset: number | null }>("query", "run", "--json", "{}");
  assert.deepEqual(listing.items.map(item => item.id).sort(), expectedIds);
  assert.equal(listing.nextOffset, null);
  const { items } = cli<{ items: Block[] }>("block", "list", "--object", note.id);
  const actual = items.find(item => item.id === nested.id);
  assert.deepEqual(actual, nested);
  assert.ok(nested.depth > 1);
  const versions = cli<{ items: FileVersion[] }>("file", "versions", "--id", file.id).items;
  assert.deepEqual(versions.map(({ id, sha256 }) => ({ id, sha256 })), [latest, file.currentVersion].map(({ id, sha256 }) => ({ id, sha256 })));
  for (const version of versions) {
    const path = join(dirname(fixturePath), `downloaded-${version.sequence}.pdf`);
    cli("file", "download", "--id", file.id, "--version", version.id, "--out", path);
    assert.equal(digest(await readFile(path)), version.sha256);
  }

  const denied = alternateCLI(other, workspace, "file", "download", "--id", file.id, "--version", file.currentVersion.id,
    "--out", join(dirname(fixturePath), "denied.pdf"));
  assert.notEqual(denied.exitCode, 0);
  assert.equal(JSON.parse(denied.stderr.toString()).error.code, "forbidden");
  assert.equal(await Bun.file(join(dirname(fixturePath), "denied.pdf")).exists(), false);
  const readOnly = alternateCLI(user, workspace, "object", "create", "--title", "Denied reader creation", "--key", key());
  assert.notEqual(readOnly.exitCode, 0);
  assert.equal(JSON.parse(readOnly.stderr.toString()).error.code, "forbidden");

  const privateHits = await eventually("Private workspace keyword search", () => {
    const response = alternateCLI(other, otherWorkspace, "search", "run", "--query", blockQuery);
    assert.equal(response.exitCode, 0, response.stderr.toString());
    return JSON.parse(response.stdout.toString()) as SearchResponse;
  }, response => response.items.some(item => item.source.objectId === fixture.privateNote.id && item.text.includes(blockQuery)));
  assert.ok(privateHits.items.every(item => item.source.workspaceId === otherWorkspace));

  const queries = [
    { term: titleQuery, objectId: note.id },
    { term: blockQuery, objectId: note.id, blockId: keywordBlock.id },
    { term: pdfQuery, objectId: file.id, versionId: file.currentVersion.id, page: 3 },
    { term: semanticQuery, objectId: note.id, blockId: nested.id, semantic: true },
  ];
  for (const { term, semantic, ...source } of queries) {
    const response = await eventually(`CLI search ${term}`,
      () => cli<SearchResponse>("search", "run", "--query", term, "--limit", "5"),
      output => Boolean((!semantic || output.semanticAvailable) && output.items.some(item =>
        match(item.source, { workspaceId: workspace, ...source }))));
    checkResults(response, source, fixture, semantic);
  }
}

async function search(page: Page, query: string, source: SourceRef) {
  await page.getByRole("button", { name: "工作空間指令", exact: true }).click();
  await page.getByRole("combobox", { name: "搜尋指令", exact: true }).fill(query);
  const hits = page.getByRole("listbox", { name: "搜尋結果", exact: true });
  const selected = hits.locator(`[data-search-source=${JSON.stringify(sourceHref(source))}]`);
  await selected.waitFor();
  const candidates = await hits.getByRole("option").evaluateAll(items => items.map(item => item.getAttribute("data-search-source")));
  assert.ok(candidates.indexOf(sourceHref(source)) < 5, `Expected Web source in first five for ${query}`);
  assert.equal(candidates.filter(candidate => candidate === sourceHref(source)).length, 1);
  await selected.click();
  await page.waitForURL(address => {
    const actual = parseSource(address.href, base.origin);
    return actual !== null && match(actual, source);
  });
}

async function verifyWeb(browser: Browser, fixture: Fixture) {
  const { note, file, nested } = fixture;
  const page = await signIn(browser, url(workspace), user);
  const listing = page.getByRole("table", { name: "物件列表", exact: true });
  await listing.getByRole("link", { name: note.title, exact: true }).waitFor();
  assert.deepEqual((await listing.getByRole("link").allTextContents()).sort(), [file.title, note.title].sort());
  await search(page, semanticQuery, { workspaceId: workspace, objectId: note.id, blockId: nested.id });
  const anchored = page.locator(`[data-block-id="${nested.id}"][data-source-target]`);
  await anchored.waitFor();
  assert.equal((await anchored.textContent())?.trim(), passage);
  assert.equal(await anchored.evaluate(element => !!element.closest("ul ul")), true);

  const source = { workspaceId: workspace, objectId: file.id, versionId: file.currentVersion.id, page: 3 };
  await search(page, pdfQuery, source);
  const iframe = page.getByTitle("PDF 預覽", { exact: true });
  await iframe.waitFor();
  const preview = (await iframe.getAttribute("src"))!;
  assert.equal(new URLSearchParams(new URL(preview).hash.slice(1)).get("page"), "3");
  const restoredBytes = await page.evaluate(async href => Array.from(new Uint8Array(await (await fetch(href)).arrayBuffer())), preview);
  assert.equal(digest(new Uint8Array(restoredBytes)), file.currentVersion.sha256);
  const screenshot = process.env.ZORID_SCREENSHOT_DIR;
  if (screenshot) {
    await mkdir(screenshot, { recursive: true });
    await Bun.sleep(750);
    await page.screenshot({ path: join(screenshot, "zorid-restored-search-pdf-page-3.png"), animations: "disabled" });
  }
  const outsider = await signIn(browser, new URL(sourceHref(source), base).href, other);
  await outsider.getByRole("alert").filter({ hasText: "無法開啟來源" }).waitFor();
  assert.equal(await outsider.getByTitle("PDF 預覽", { exact: true }).count(), 0);
  assert.equal(await outsider.getByText(file.title, { exact: true }).count(), 0);
}

const phase = process.argv[2];
if (phase !== "seed" && phase !== "verify") throw new Error("Use `bun scripts/test-search-restore.ts` to run both phases");
const browser = await chromium.launch({ headless: process.env.ZORID_HEADED !== "1" });
try {
  const fixture: Fixture = phase === "seed" ? await seed(browser) : await Bun.file(fixturePath).json();
  await verifyCLI(fixture);
  if (phase === "seed") await Bun.write(fixturePath, JSON.stringify(fixture));
  else await verifyWeb(browser, fixture);
  console.log(phase === "seed" ? "Verified source database and both file versions before backup."
    : "PASS: Fresh PostgreSQL and bucket, rebuilt keyword and semantic search, unchanged nested block ID and pinned PDF bytes, and restored authorization in Web and CLI.");
} finally {
  await browser.close();
}
