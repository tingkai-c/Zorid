import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { cli, openObject, type TestObject } from "./client";
import { digest, pdf } from "./file-fixtures";

const tabList = (page: Page) => page.getByRole("tablist", { name: "工作空間分頁", exact: true });
const tab = (page: Page, item: TestObject) => tabList(page).getByRole("tab", { name: item.title, exact: true });
const heading = (page: Page, item: TestObject) => page.getByRole("heading", { level: 1, name: item.title, exact: true });
const objectLink = (page: Page, item: TestObject) =>
  page.getByRole("region", { name: "物件", exact: true })
    .locator(`[data-sidebar-object="${item.id}"]`).getByRole("link", { name: item.title, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function active(page: Page, item: TestObject) {
  await tab(page, item).and(page.locator('[aria-selected="true"]')).waitFor();
  await heading(page, item).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("object"), item.id);
}

async function order(page: Page, items: TestObject[]) {
  const tabs = tabList(page).getByRole("tab");
  const labels = () => tabs.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label") || node.textContent?.trim()));
  const expected = items.map(item => item.title);
  const deadline = Date.now() + 4000;
  for (let before = await labels(); Date.now() < deadline && before.join() !== expected.join(); before = await labels()) {
    await Bun.sleep(20);
  }
  assert.deepEqual(await labels(), expected);
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  assert.ok(box, `No bounds for ${locator}`);
  return box;
}

async function reorderBefore(page: Page, from: TestObject, to: TestObject) {
  const source = await bounds(tab(page, from));
  const target = await bounds(tab(page, to));
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 4, target.y + target.height / 2, { steps: 16 });
  await page.mouse.up();
}

async function capture(page: Page, device: string) {
  const directory = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `zorid-workspace-tabs-${device}.png`), animations: "disabled" });
}

async function assertPDF(page: Page, pageNumber: number) {
  const frame = page.locator(`iframe[title="PDF 預覽"][src*="#page=${pageNumber}&"]`);
  const canvas = page.getByRole("img", { name: `PDF 第 ${pageNumber} 頁`, exact: true });
  const viewer = frame.or(canvas);
  await viewer.waitFor();
  assert.equal(await page.getByRole("spinbutton", { name: "PDF 頁碼" }).inputValue(), String(pageNumber));
  return viewer;
}

const browser = await chromium.launch();
const temporary = await mkdtemp(join(tmpdir(), "zorid-workspace-tabs-"));
try {
  const suffix = crypto.randomUUID().slice(0, 5);
  const create = (title: string) => cli("object", "create", "--title", `${title} · ${suffix}`, "--key", crypto.randomUUID());
  const origin = create("訪談筆記");
  const destination = create("展場紀錄");
  const reading = create("長篇觀察");
  const reference = create("資料索引");
  const bytes = pdf("Opening notes", "Interview, second page", "Appendix");
  const path = join(temporary, `訪談附件-${suffix}.pdf`);
  await writeFile(path, bytes);
  const document = cli("file", "upload", "--file", path, "--key", crypto.randomUUID());
  const page = await openObject(browser, origin, { viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  const initialPages = page.context().pages().length;
  await active(page, origin);
  await order(page, [origin]);

  await objectLink(page, destination).click();
  await active(page, destination);
  await order(page, [destination]);
  await page.keyboard.press("Alt+ArrowLeft");
  await active(page, origin);
  await page.keyboard.press("Alt+ArrowRight");
  await active(page, destination);

  await objectLink(page, reading).click({ modifiers: ["Control"] });
  await active(page, reading);
  await order(page, [destination, reading]);
  await objectLink(page, reference).click({ button: "middle" });
  await active(page, reference);
  await order(page, [destination, reading, reference]);
  assert.equal(page.context().pages().length, initialPages, "Object links opened an external browser tab");
  await page.keyboard.press("Control+Tab");
  await active(page, destination);
  await reorderBefore(page, reference, destination);
  await order(page, [reference, destination, reading]);
  await tab(page, destination).press("ArrowRight");
  await active(page, reading);
  await tab(page, reading).press("Shift+ArrowLeft");
  await order(page, [reference, reading, destination]);
  await tab(page, reading).press("Shift+ArrowRight");
  await order(page, [reference, destination, reading]);
  await objectLink(page, reference).click({ modifiers: ["Control"] });
  await active(page, reference);
  await order(page, [reference, destination, reading]);
  await tab(page, destination).click();
  await active(page, destination);

  await objectLink(page, document).click();
  await active(page, document);
  await assertPDF(page, 1);
  const download = page.waitForEvent("download");
  await button(page, "下載原檔").click();
  assert.equal(digest(await readFile(await (await download).path())), digest(bytes));
  const pdfPage = page.getByRole("spinbutton", { name: "PDF 頁碼" });
  await pdfPage.fill("2");
  await button(page, "跳至頁面").click();
  const initialPDF = await (await assertPDF(page, 2)).elementHandle();
  await capture(page, "desktop");

  await tab(page, reading).click();
  await active(page, reading);
  assert.equal(await initialPDF.evaluate(element => element.isConnected && element.closest("[data-inactive]") !== null), true);
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
  await editor.click();
  for (let line = 1; line <= 34; line++) {
    if (line !== 1) await page.keyboard.press("Enter");
    await page.keyboard.insertText(`現場觀察記錄 ${line}。動線與觀看位置。`);
  }
  await page.evaluate(() => window.scrollTo(0, 460));
  await page.waitForFunction(() => window.scrollY === 460);

  await tab(page, document).click();
  await active(page, document);
  const restoredPDF = await assertPDF(page, 2);
  assert.equal(await restoredPDF.evaluate((element, previous) => element === previous, initialPDF), true);
  await initialPDF.dispose();
  await tab(page, reading).click();
  await active(page, reading);
  await page.waitForFunction(() => window.scrollY === 460);

  await tab(page, document).click();
  await active(page, document);
  await page.reload();
  await active(page, document);
  await order(page, [reference, document, reading]);
  const reopenedPDF = await (await assertPDF(page, 2)).elementHandle();

  await tab(page, reading).click();
  await active(page, reading);
  await editor.getByText("現場觀察記錄 34。動線與觀看位置。", { exact: true }).waitFor({ state: "attached" });
  await page.waitForFunction(() => window.scrollY === 460);

  await page.setViewportSize({ width: 390, height: 844 });
  await tab(page, document).click();
  await active(page, document);
  await assertPDF(page, 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await capture(page, "narrow");

  await button(page, `關閉分頁：${reference.title}`).click();
  await order(page, [document, reading]);
  await active(page, document);
  await button(page, `關閉分頁：${document.title}`).click();
  await order(page, [reading]);
  await active(page, reading);
  assert.equal(await reopenedPDF.evaluate(element => element.isConnected), false);
  await reopenedPDF.dispose();

  await button(page, "新增分頁").click();
  const palette = page.getByRole("dialog", { name: "工作空間指令", exact: true });
  await palette.waitFor();
  await palette.getByRole("combobox", { name: "搜尋指令" }).fill(reference.title);
  await palette.getByRole("option", { name: reference.title, exact: true }).click();
  await active(page, reference);
  await order(page, [reading, reference]);
  await tab(page, reference).press("Delete");
  await active(page, reading);
  await order(page, [reading]);

  await page.keyboard.press("Control+k");
  await palette.getByRole("combobox", { name: "搜尋指令" }).fill(destination.title);
  await palette.getByRole("option", { name: destination.title, exact: true }).click({ modifiers: ["Control"] });
  await active(page, destination);
  await order(page, [reading, destination]);
  await tab(page, destination).click({ button: "middle" });
  await active(page, reading);
  await order(page, [reading]);

  console.log("PASS: current and new workspace tabs, local history, keyboard switch, pointer order, retained PDF reader, scroll restoration, reload, narrow tabs, close and new-tab search");
} finally {
  await browser.close();
  await rm(temporary, { recursive: true, force: true });
}
