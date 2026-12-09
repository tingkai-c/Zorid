import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import type { ObjectPage, SavedView, WorkspaceObject } from "@zorid/core";
import { cli, openObject } from "./client";

const unique = crypto.randomUUID().slice(0, 8);
const databaseTitle = `田野調查 ${unique}`;
const rowTitle = "訪談紀錄";
const paragraphText = "先整理訪談提綱，再記錄每次田野調查。";
const document = (title: string) => cli("object", "create", "--title", title, "--key", crypto.randomUUID());
const note = document("田野筆記");
const linkNote = document("調查摘要");
const body = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const database = (page: Page) => page.getByRole("region", { name: "內嵌檢視", exact: true });

async function insertDatabase(page: Page, label: string) {
  await page.locator('[data-body-sync="synced"]').waitFor();
  await body(page).click();
  await page.keyboard.press("/");
  const slash = page.getByRole("listbox", { name: "插入區塊", exact: true });
  await slash.getByRole("option", { name: "表格", exact: true }).waitFor();
  await slash.getByRole("option", { name: label, exact: true }).click();
  await database(page).getByLabel("資料庫名稱", { exact: true }).waitFor();
}

async function capture(page: Page, name: string) {
  const dir = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (dir) await page.screenshot({ path: join(dir, `zorid-database-${name}.png`), animations: "disabled" });
}

const browser = await chromium.launch();
try {
  const page = await openObject(browser, note, { viewport: { width: 1440, height: 900 } });
  await insertDatabase(page, "內嵌資料庫");
  const inline = database(page);
  const name = inline.getByLabel("資料庫名稱", { exact: true });
  await name.fill(databaseTitle);
  await capture(page, "setup-desktop");
  const created = page.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/databases"),
  );
  await inline.getByRole("button", { name: "新增空白資料來源", exact: true }).click();
  const response = await created;
  assert.equal(response.status(), 201);
  const { id } = await response.json() as SavedView;
  const saved = cli<SavedView>("view", "get", "--id", id);
  assert.equal(saved.title, databaseTitle);
  assert.equal(saved.layout, "table");
  const sourceId = saved.query.collectionId;
  assert.ok(sourceId, "The saved view has a source collection");
  const source = cli<WorkspaceObject>("object", "get", "--id", sourceId);
  assert.equal(source.kind, "collection");
  assert.equal(source.title, databaseTitle);

  await inline.getByRole("tab", { name: databaseTitle, exact: true, selected: true }).waitFor();
  await inline.getByText("目前沒有符合條件的物件。", { exact: true }).waitFor();
  assert.deepEqual(cli<ObjectPage>("view", "run", "--id", id).items, []);
  await inline.getByRole("button", { name: "新增資料列", exact: true }).click();
  const title = inline.getByRole("textbox", { name: "資料列標題", exact: true });
  await title.fill(rowTitle);
  await title.press("Enter");
  const row = inline.getByRole("link", { name: rowTitle, exact: true });
  await row.waitFor();
  const rowId = new URL(await row.evaluate(link => (link as HTMLAnchorElement).href)).searchParams.get("object");
  const rows = cli<ObjectPage>("view", "run", "--id", id).items;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, rowId);
  assert.deepEqual(rows[0].collections, [sourceId]);

  const below = body(page).locator(".inline-view-block + p");
  await below.click();
  await page.keyboard.insertText(paragraphText);
  await below.filter({ hasText: paragraphText }).hover();
  const grip = await page.getByRole("button", { name: "區塊操作", exact: true }).boundingBox();
  const target = await body(page).locator(".inline-view-block").boundingBox();
  assert.ok(grip && target);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 30, target.y + 2, { steps: 16 });
  await page.locator('[data-block-drop-indicator][data-drop-axis="horizontal"]').waitFor();
  await page.mouse.up();
  const reordered = (current: Page) => body(current).locator("p:has(+ .inline-view-block)").filter({ hasText: paragraphText });
  await reordered(page).waitFor();
  await page.locator('[data-body-sync="synced"]').waitFor();
  await capture(page, "table-desktop");

  const mobile = await openObject(browser, note, {
    viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce",
  });
  const mobileView = database(mobile);
  await reordered(mobile).waitFor();
  await mobileView.getByRole("tab", { name: databaseTitle, exact: true, selected: true }).waitFor();
  await mobileView.getByRole("link", { name: rowTitle, exact: true }).waitFor();
  const width = await mobile.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert.ok(width.document <= width.viewport, JSON.stringify(width));
  await capture(mobile, "table-narrow");
  await mobileView.getByRole("button", { name: "內嵌檢視設定", exact: true }).tap();
  const settings = mobileView.getByRole("dialog", { name: "內嵌檢視設定" });
  await settings.getByRole("button", { name: /更多設定/ }).tap();
  await settings.getByRole("button", { name: "開啟原始檢視", exact: true }).tap();
  await mobile.getByRole("heading", { name: databaseTitle, exact: true }).waitFor();
  assert.equal(new URL(mobile.url()).searchParams.get("object"), id);

  const linked = await openObject(browser, linkNote);
  await insertDatabase(linked, "表格檢視");
  const linkedView = database(linked);
  await linkedView.getByRole("button", { name: "連結現有資料來源", exact: true }).click();
  await linkedView.getByLabel("尋找現有資料來源").fill(databaseTitle);
  await linkedView.getByRole("group", {name: "已儲存的檢視"}).getByRole("button", { name: databaseTitle, exact: true }).click();
  await linkedView.getByRole("link", { name: rowTitle, exact: true }).waitFor();
  await linked.locator('[data-body-sync="synced"]').waitFor();
  await linked.reload();
  await linkedView.getByRole("tab", { name: databaseTitle, exact: true, selected: true }).waitFor();
  await linkedView.getByRole("link", { name: rowTitle, exact: true }).waitFor();
  const fromCollection = await openObject(browser, document("集合檢視"));
  await insertDatabase(fromCollection, "內嵌資料庫");
  const fromSource = database(fromCollection);
  await fromSource.getByRole("button", {name: "連結現有資料來源"}).click();
  await fromSource.getByLabel("尋找現有資料來源").fill(databaseTitle);
  await fromSource.getByRole("group", {name: "資料集合"}).getByRole("button", {name: databaseTitle, exact: true}).click();
  await fromSource.getByRole("link", {name: rowTitle}).waitFor();
  await fromSource.getByRole("button", {name: "新增欄位", exact:true}).click();
  const properties = fromSource.getByRole("dialog", {name: "內嵌檢視設定"});
  await properties.getByRole("button", {name:"新增屬性", exact:true}).waitFor();
  console.log("PASS: slash database setup, saved source and scoped row, block dragging, narrow reopen and linking the saved view");
} finally {
  await browser.close();
}
