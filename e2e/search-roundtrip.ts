import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";

import { cli, openObject, runWorkspaceCommand, type TestObject, workspace } from "./client";
import { digest, pdf } from "./file-fixtures";

interface Source {
  workspaceId: string;
  objectId: string;
  blockId?: string;
  versionId?: string;
  page?: number;
}

interface Hit {
  title: string;
  text: string;
  kind: "title" | "block" | "page";
  source: Source;
}

interface Job {
  id: string;
  objectId: string;
  versionId?: string;
  title: string;
  state: "pending" | "running" | "failed" | "completed";
  updatedAt: string;
  lastError?: string;
}

const key = () => crypto.randomUUID();
const editor = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const palette = (page: Page) => page.getByRole("dialog", { name: "工作空間指令", exact: true });
const searchInput = (page: Page) => palette(page).getByRole("combobox", { name: "搜尋指令", exact: true });
const indexedOptions = (page: Page) => palette(page).getByRole("listbox", { name: "搜尋結果" }).getByRole("option");
const trigger = (page: Page) => page.getByRole("button", { name: "工作空間指令", exact: true });
const position = ({ workspaceId, objectId, blockId, versionId, page }: Source) =>
  JSON.stringify([workspaceId, objectId, blockId, versionId, page]);

const search = (query: string, limit = 25) => cli<{ items: Hit[]; semanticAvailable: boolean }>(
  "search", "run", "--query", query, "--limit", String(limit),
);

const jobs = () => cli<{ items: Job[] }>("search", "jobs", "--limit", "100").items;

async function until<T>(message: string, read: () => T | Promise<T>, match: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 45_000;
  let value: T;
  do {
    value = await read();
    if (match(value)) return value;
    await Bun.sleep(200);
  } while (Date.now() < deadline);
  throw new Error(`${message}: ${JSON.stringify(value)}`);
}

async function stateFor(objectId: string, state: Job["state"], versionId?: string, changedSince?: string) {
  const items = await until(`Index job ${state} for ${objectId}`, jobs, entries =>
    entries.some(job => job.objectId === objectId && job.versionId === versionId &&
      job.state === state && job.updatedAt !== changedSince));
  return items.find(job => job.objectId === objectId && job.versionId === versionId &&
    job.state === state && job.updatedAt !== changedSince)!;
}

function assertTop(query: string, expected: Source) {
  const response = search(query, 5);
  assert.ok(response.semanticAvailable, "The semantic test requires the real configured embedding service");
  assert.ok(response.items.some(hit => position(hit.source) === position(expected)), JSON.stringify(response.items));
  assert.equal(new Set(response.items.map(hit => position(hit.source))).size, response.items.length);
  return response.items;
}

function sourceFromURL(url: URL): Source {
  const versionId = url.searchParams.get("version") ?? undefined;
  const blockId = url.searchParams.get("block") ?? undefined;
  const page = url.searchParams.get("page");
  return {
    workspaceId: url.searchParams.get("workspace") ?? "",
    objectId: url.searchParams.get("object") ?? "",
    versionId, blockId, page: page === null ? undefined : Number(page),
  };
}

async function searchIn(page: Page, query: string) {
  if (!(await palette(page).isVisible())) await page.keyboard.press("Meta+k");
  const input = searchInput(page);
  await input.waitFor();
  assert.equal(await input.evaluate(element => document.activeElement === element), true);
  await input.fill(query);
  return input;
}

async function optionFor(page: Page, source: Source) {
  const options = indexedOptions(page);
  const selector = Object.entries({
    workspace: source.workspaceId, object: source.objectId, block: source.blockId,
    version: source.versionId, page: source.page,
  }).filter(([, value]) => value !== undefined)
    .map(([name, value]) => `[data-search-source*="${name}=${value}"]`).join("");
  const target = options.and(page.locator(selector));
  await target.waitFor();
  return target;
}

async function assertWebTop(page: Page, query: string, source: Source) {
  const input = await searchIn(page, query);
  const target = await optionFor(page, source);
  assert.ok(await target.evaluate(element => {
    const options = Array.from(element.closest('[role="listbox"]')?.querySelectorAll('[data-search-kind]') ?? []);
    const rank = options.indexOf(element);
    return rank >= 0 && rank < 5;
  }), `Expected source within the first five Web results for "${query}"`);
  return { input, target };
}

async function selectWithKeyboard(input: Locator, target: Locator) {
  const id = await target.getAttribute("id");
  assert.ok(id);
  for (let count = 0; count < 26 && await input.getAttribute("aria-activedescendant") !== id; count++) {
    await input.press("ArrowDown");
  }
  assert.equal(await input.getAttribute("aria-activedescendant"), id);
}

async function followWithKeyboard(page: Page, input: Locator, target: Locator) {
  await selectWithKeyboard(input, target);
  await input.press("Enter");
  await palette(page).waitFor({ state: "hidden" });
}

async function capture(page: Page, name: string, pdfPaint = false) {
  const output = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!output) return;
  await mkdir(output, { recursive: true });
  if (pdfPaint) await Bun.sleep(750);
  await page.screenshot({ path: join(output, `zorid-search-${name}.png`), animations: "disabled" });
}

async function createNested(page: Page, phrases: string[]) {
  await page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
  await editor(page).click();
  await page.keyboard.press("/");
  await page.getByRole("listbox", { name: "插入區塊" }).getByRole("option", { name: "項目清單", exact: true }).click();
  await page.keyboard.insertText("能源與倉運紀錄");
  for (const [index, phrase] of phrases.entries()) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(phrase);
    if (index === 0) await page.keyboard.press("Tab");
  }
  return Promise.all(phrases.map(async phrase => {
    const row = editor(page).locator("ul ul").getByText(phrase, { exact: true });
    await row.waitFor();
    const id = await row.evaluate(node => node.closest("[data-block-id]")?.getAttribute("data-block-id"));
    assert.ok(id);
    return id;
  }));
}

function outsiderObject(title: string): TestObject | undefined {
  const otherWorkspace = process.env.ZORID_OTHER_WORKSPACE;
  const token = process.env.ZORID_OTHER_WORKSPACE_TOKEN;
  if (!otherWorkspace || !token) return;
  const result = Bun.spawnSync([process.env.ZORID_CLI!, "object", "create", "--title", title, "--key", key()], {
    env: { PATH: process.env.PATH, ZORID_WORKSPACE: otherWorkspace, ZORID_TOKEN: token, ZORID_API_URL: process.env.ZORID_API_URL },
    stdout: "pipe", stderr: "pipe",
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

const browser = await chromium.launch({ channel: "chromium", headless: process.env.ZORID_HEADED !== "1" });
const directory = await mkdtemp(join(tmpdir(), "zorid-search-"));
const pdfFailure = process.env.ZORID_TEST_PDF_FAILURE_FILE;
const embedFailure = process.env.ZORID_TEST_EMBED_FAILURE_FILE;
const enableFailure = (path: string) => writeFile(path, "");
const clearFailure = (path: string) => rm(path, { force: true });
try {
  const suffix = key().slice(0, 8);
  const lesson = `THERM-${suffix}`;
  const course = cli("object", "create", "--title", `環境工程課 ${lesson}`, "--key", key());
  const notes = cli("object", "create", "--title", `作業紀錄 ${suffix}`, "--key", key());
  const passage = "A geothermal heat pump uses the stable underground temperature to warm the school building in winter.";
  const coldStorage = "收貨人需把農產置入冷藏庫以延緩腐敗。";
  const chineseQuery = "校舍如何利用地底的恆溫過冬？";
  const englishQuery = "What method keeps classrooms comfortable during cold months by exploiting subterranean thermal energy?";
  const words = (value: string) => value.toLowerCase().match(/[a-z]+/g) ?? [];
  assert.equal(words(englishQuery).some(word => words(passage).includes(word)), false);
  const page = await openObject(browser, notes, { viewport: { width: 1440, height: 960 } });
  const [energyId, warehouseId] = await createNested(page, [passage, coldStorage]);
  const energy: Source = { workspaceId: workspace, objectId: notes.id, blockId: energyId };
  const warehouse: Source = { workspaceId: workspace, objectId: notes.id, blockId: warehouseId };

  const distractors = [
    "Library's wartime newspaper archive",
    "Selecting chorus parts for a choir concert",
    "Data center power redundancy",
    "Buying tickets for the commuter railway",
    "Keeping coral healthy inside an aquarium",
    "Irrigation scheduling for summer gardens",
    "Handwriting in medieval correspondence",
    "Refinishing antique metal surfaces",
  ].map(title => cli("object", "create", "--title", title, "--key", key()));
  const outsider = outsiderObject(`${lesson} ${passage} 隔離工作空間`);
  if (!outsider) console.log("SKIP: workspace exclusion fixture requires ZORID_OTHER_WORKSPACE and its token");

  const title: Source = { workspaceId: workspace, objectId: course.id };
  await stateFor(course.id, "completed");
  await stateFor(notes.id, "completed");
  await until("English and Chinese nested blocks indexed", () => search(`${passage} 冷藏庫`),
    response => [energy, warehouse].every(source => response.items.some(hit => position(hit.source) === position(source))));
  await Promise.all(distractors.map(object => stateFor(object.id, "completed")));
  if (outsider) {
    const response = () => fetch(new URL(`/v1/workspaces/${outsider.workspaceId}/search?q=${encodeURIComponent(lesson)}`, process.env.ZORID_API_URL), {
      headers: { Authorization: `Bearer ${process.env.ZORID_OTHER_WORKSPACE_TOKEN}` },
    }).then(async result => {
      assert.ok(result.ok, `Outsider fixture query returned ${result.status}`);
      return await result.json() as { items: Hit[] };
    });
    await until("Outside workspace fixture is itself searchable", response,
      result => result.items.some(hit => hit.source.objectId === outsider.id));
  }

  const titleHits = assertTop(lesson, title);
  assert.ok(titleHits.every(hit => hit.source.workspaceId === workspace && hit.source.objectId !== outsider?.id &&
    !hit.title.includes("隔離工作空間") && !hit.text.includes("隔離工作空間")));
  const titleResult = await assertWebTop(page, lesson, title);
  assert.equal(await palette(page).getByText(/隔離工作空間/).count(), 0);
  await followWithKeyboard(page, titleResult.input, titleResult.target);
  await page.getByRole("heading", { name: course.title, exact: true }).waitFor();
  assert.equal(position(sourceFromURL(new URL(page.url()))), position(title));
  const chinese = assertTop(chineseQuery, energy);
  assert.ok(chinese.every(hit => hit.source.workspaceId === workspace && hit.source.objectId !== outsider?.id &&
    !hit.title.includes("隔離工作空間") && !hit.text.includes("隔離工作空間")));
  const semantic = await assertWebTop(page, chineseQuery, energy);
  await selectWithKeyboard(semantic.input, semantic.target);
  await capture(page, "semantic-desktop");
  assertTop(englishQuery, energy);
  await assertWebTop(page, englishQuery, energy);
  const produceQuery = "How can vegetables stay fresh longer after delivery?";
  assertTop(produceQuery, warehouse);
  await assertWebTop(page, produceQuery, warehouse);
  assertTop("冷藏庫", warehouse);
  const exact = await assertWebTop(page, "冷藏庫", warehouse);
  await followWithKeyboard(page, exact.input, exact.target);
  await page.locator(`[data-block-id="${warehouseId}"][data-source-target]`).waitFor();
  assert.equal(position(sourceFromURL(new URL(page.url()))), position(warehouse));

  await page.goto(new URL(`/?${new URLSearchParams({ workspace, object: notes.id })}`, page.url()).toString());
  const energyRow = editor(page).locator(`[data-block-id="${energyId}"]`);
  const beforeMove = await stateFor(notes.id, "completed");
  await energyRow.getByText(passage, { exact: true }).click();
  await page.keyboard.press("Shift+Tab");
  await editor(page).locator(`:scope > ul > [data-block-id="${energyId}"]`).waitFor();
  await stateFor(notes.id, "completed", undefined, beforeMove.updatedAt);
  assertTop(englishQuery, energy);
  const moved = await assertWebTop(page, englishQuery, energy);
  await followWithKeyboard(page, moved.input, moved.target);
  const highlighted = page.locator(`[data-block-id="${energyId}"][data-source-target]`);
  await highlighted.waitFor();
  assert.ok(await highlighted.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  }));
  await capture(page, "moved-block");

  const rawPDF = pdf("Table of figures", "Sampling method Rhodamine", "Spectrofluorometric Rhodamine");
  const path = join(directory, `河流採樣 ${suffix}.pdf`);
  await writeFile(path, rawPDF);
  if (pdfFailure) await enableFailure(pdfFailure);
  const file = cli<TestObject & { currentVersion: { id: string } }>("file", "upload", "--file", path, "--key", key());
  const filePage: Source = { workspaceId: workspace, objectId: file.id, versionId: file.currentVersion.id, page: 3 };
  const fileRow = (state: string) => page.locator(`[data-index-state="${state}"]`)
    .filter({ hasText: file.currentVersion.id });
  await runWorkspaceCommand(page, "索引狀態");
  if (pdfFailure) {
    const failed = await stateFor(file.id, "failed", file.currentVersion.id);
    assert.ok(failed.lastError);
    await fileRow("failed").waitFor();
    await capture(page, "index-failed");
    await clearFailure(pdfFailure);
    await fileRow("failed").getByRole("button", { name: "重試索引", exact: true }).click();
  } else console.log("SKIP: PDF fault injection requires ZORID_TEST_PDF_FAILURE_FILE");

  const completed = await stateFor(file.id, "completed", file.currentVersion.id);
  await fileRow("completed").waitFor();
  await capture(page, "index-completed");
  await fileRow("completed").getByRole("button", { name: "重新索引", exact: true }).click();
  await stateFor(file.id, "completed", file.currentVersion.id, completed.updatedAt);
  assert.equal(search("Spectrofluorometric Rhodamine").items.filter(hit => position(hit.source) === position(filePage)).length, 1);
  const pdfResult = await assertWebTop(page, "Spectrofluorometric Rhodamine", filePage);
  await followWithKeyboard(page, pdfResult.input, pdfResult.target);
  assert.equal(position(sourceFromURL(new URL(page.url()))), position(filePage));
  const iframe = page.locator('iframe[title="PDF 預覽"]');
  await iframe.waitFor({ state: "attached" });
  const src = await iframe.getAttribute("src");
  assert.ok(src && new URLSearchParams(new URL(src).hash.slice(1)).get("page") === "3");
  const bytes = await page.evaluate(async url =>
    Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), src);
  assert.equal(digest(Buffer.from(bytes)), digest(rawPDF));
  await capture(page, "pdf-page", true);

  const mobile = await openObject(browser, notes, { viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
  const mobileResult = await assertWebTop(mobile, chineseQuery, energy);
  await selectWithKeyboard(mobileResult.input, mobileResult.target);
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(mobile, "semantic-narrow");
  await palette(mobile).getByRole("button", { name: "關閉", exact: true }).tap();
  await palette(mobile).waitFor({ state: "hidden" });

  const mobileQuery = "Rhodamine";
  const origin = mobile.url();
  await mobile.getByRole("button", { name: "展開物件側欄", exact: true }).tap();
  await trigger(mobile).tap();
  const fileFilter = palette(mobile).getByRole("button", { name: "檔案", exact: true });
  await fileFilter.tap();
  await searchInput(mobile).fill(mobileQuery);
  const otherPage = { ...filePage, page: 2 };
  await optionFor(mobile, otherPage);

  const openPDFPage = async (source: Source) => {
    await (await optionFor(mobile, source)).tap();
    await palette(mobile).waitFor({ state: "hidden" });
    await mobile.waitForURL(address => position(sourceFromURL(address)) === position(source));
    await mobile.locator(`iframe[title="PDF 預覽"][src*="#page=${source.page}&"]`).waitFor();
  };
  const checkRestoredSearch = async (lastSource: Source) => {
    await mobile.waitForURL(origin);
    const input = searchInput(mobile);
    await input.waitFor();
    assert.equal(await input.inputValue(), mobileQuery);
    assert.equal(await input.evaluate(element => document.activeElement === element), true);
    assert.equal(await fileFilter.getAttribute("aria-pressed"), "true");
    await optionFor(mobile, filePage);
    await optionFor(mobile, otherPage);
    assert.equal(await (await optionFor(mobile, lastSource)).getAttribute("aria-selected"), "true");
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await openPDFPage(filePage);
  await capture(mobile, "history-pdf-narrow", true);
  await mobile.getByRole("button", { name: "返回搜尋結果", exact: true }).tap();
  await checkRestoredSearch(filePage);
  await capture(mobile, "history-restored-narrow");
  await mobile.keyboard.press("Alt+ArrowRight");
  await mobile.waitForURL(address => position(sourceFromURL(address)) === position(filePage));
  await palette(mobile).waitFor({ state: "hidden" });
  await mobile.keyboard.press("Alt+ArrowLeft");
  await checkRestoredSearch(filePage);
  await openPDFPage(otherPage);
  await capture(mobile, "history-second-pdf-narrow", true);
  await mobile.goBack();
  await checkRestoredSearch(otherPage);
  await palette(mobile).getByRole("button", { name: "關閉", exact: true }).tap();
  await palette(mobile).waitFor({ state: "hidden" });
  await mobile.close();

  if (embedFailure) {
    await writeFile(embedFailure, "all");
    const fallback = search("Spectrofluorometric Rhodamine", 5);
    assert.equal(fallback.semanticAvailable, false);
    assert.ok(fallback.items.some(hit => position(hit.source) === position(filePage)));
    await assertWebTop(page, "Spectrofluorometric Rhodamine", filePage);
    await palette(page).getByText("語意搜尋暫時無法使用，仍可搜尋關鍵字。", { exact: true }).waitFor();
    await capture(page, "keyword-fallback");
    await page.keyboard.press("Escape");
    await clearFailure(embedFailure);
    await until("Embedding service restored", () => search(chineseQuery, 5), response => response.semanticAvailable);
  } else console.log("SKIP: embedding fault injection requires ZORID_TEST_EMBED_FAILURE_FILE");

  const prior = await stateFor(notes.id, "completed");
  const edited = "A microscope resolves pollen grain surfaces under polarized light.";
  if (embedFailure) await writeFile(embedFailure, "passage");
  cli("block", "edit", "--id", notes.id, "--block", energyId, "--operation", "replace",
    "--expected-text", passage, "--text", edited, "--key", key());
  if (embedFailure) {
    const indexingFailure = await stateFor(notes.id, "failed", undefined, prior.updatedAt);
    const outdated = search(englishQuery);
    assert.ok(outdated.semanticAvailable, "Query embeddings must stay available during the passage failure");
    assert.ok(outdated.items.every(hit => hit.source.blockId !== energyId && !hit.text.includes(passage)));
    const keyword = search("pollen grain surfaces").items.find(hit => position(hit.source) === position(energy));
    assert.ok(keyword?.text.includes(edited));
    await clearFailure(embedFailure);
    cli("search", "retry", "--id", indexingFailure.id, "--key", key());
  }
  await stateFor(notes.id, "completed", undefined, prior.updatedAt);
  const newHit = search("pollen grain surfaces").items.find(hit => position(hit.source) === position(energy));
  assert.ok(newHit?.text.includes("pollen grain surfaces"));
  assert.ok(search(englishQuery, 5).items.every(hit => !hit.text.includes("stable underground temperature")));
  await assertWebTop(page, "pollen grain surfaces", energy);
  await searchInput(page).press("Escape");
  await palette(page).waitFor({ state: "hidden" });

  await page.goto(new URL(`/?${new URLSearchParams({ workspace, object: notes.id })}`, page.url()).toString());
  await energyRow.getByText(edited, { exact: true }).click();
  await energyRow.evaluate(item => {
    const adjacent = item.previousElementSibling;
    const anchor = adjacent && document.createTreeWalker(adjacent, NodeFilter.SHOW_TEXT).nextNode();
    const end = document.createTreeWalker(item, NodeFilter.SHOW_TEXT).nextNode();
    if (!anchor || !end) throw new Error("Expected neighboring list rows");
    getSelection()?.setBaseAndExtent(anchor, anchor.textContent!.length, end, end.textContent!.length);
  });
  await page.keyboard.press("Backspace");
  await energyRow.waitFor({ state: "detached" });
  await until("Deleted block is absent from both keyword and semantic search", () => search("pollen grain surfaces"),
    response => response.semanticAvailable && !response.items.some(hit => hit.source.blockId === energyId));
  await until("Neighboring block remains searchable", () => search("冷藏庫"),
    response => response.items.some(hit => position(hit.source) === position(warehouse)));
  const surviving = await assertWebTop(page, "冷藏庫", warehouse);
  assert.equal(await indexedOptions(page).and(page.locator(`[data-search-source*="block=${energyId}"]`)).count(), 0);
  await surviving.input.press("Escape");
  await palette(page).waitFor({ state: "hidden" });
  const input = await searchIn(page, lesson);
  await optionFor(page, title);
  await input.press("Escape");
  await palette(page).waitFor({ state: "hidden" });
  await trigger(page).focus();
  await searchIn(page, lesson);
  await searchInput(page).press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "工作空間指令");
  console.log(`PASS: keyword and bilingual hybrid ranking, indexed source jumps, mobile search history, retries, workspace isolation, edits/deletion and degraded search · note=${notes.id} file=${file.id}`);
} finally {
  await browser.close();
  if (pdfFailure) await clearFailure(pdfFailure);
  if (embedFailure) await clearFailure(embedFailure);
  await rm(directory, { recursive: true, force: true });
}
