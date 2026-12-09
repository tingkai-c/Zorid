import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { cli, openObject } from "./client";
import { join } from "node:path";

const key = () => crypto.randomUUID();
const object = (title: string) => cli("object", "create", "--title", title, "--key", key());
const note = object("Research notebook");
const property = cli("property", "create", "--name", `Status ${key().slice(0, 8)}`, "--type", "text", "--key", key());
const makeView = (title: string, state: string) =>
  cli(
    "view",
    "create",
    "--title",
    title,
    "--layout",
    "table",
    "--columns",
    JSON.stringify([property.id]),
    "--query",
    JSON.stringify({ kind: "document", filters: [{ propertyId: property.id, op: "eq", value: state }] }),
    "--key",
    key(),
  );
const progress = makeView("In progress", "In progress");
const completed = makeView("Completed", "Done");
const tasks = ["Read the course outline", "Draft seminar questions", "Schedule the study group"];
const records = tasks.map((title, i) => {
  const o = object(title);
  return cli(
    "object",
    "update",
    "--id",
    o.id,
    "--version",
    String(o.version),
    "--properties",
    JSON.stringify({ [property.id]: i === 2 ? "Done" : "In progress" }),
    "--key",
    key(),
  );
});

async function capture(page: Page, name: string) {
  const dir = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (dir) await page.screenshot({ path: join(dir, `zorid-phase3-${name}.png`), animations: "disabled" });
}

const browser = await chromium.launch();
try {
  const p = await openObject(browser, note);
  p.on("pageerror", (e) => console.error("Browser error:", e.message));
  await p.setViewportSize({ width: 1440, height: 900 });
  const edit = p.getByRole("textbox", { name: "正文", exact: true });
  await p.locator('[data-body-sync="synced"]').waitFor();
  await edit.click();
  await p.keyboard.insertText("Course planning");
  await p.keyboard.press("Enter");
  await p.keyboard.insertText("Review the reading list and track follow-up work from this week’s seminar.");
  await p.keyboard.press("Enter");
  await p.keyboard.press("/");
  await p
    .getByRole("listbox", { name: "插入區塊" })
    .waitFor()
    .catch(async (e) => {
      console.error("Editor markup:", await edit.innerHTML());
      throw e;
    });
  await p.getByRole("option", { name: "表格檢視", exact: true }).click();
  const db = p.getByRole("region", { name: "內嵌檢視" });
  await db.getByRole("button", { name: "連結現有資料來源", exact: true }).click();
  await db.getByLabel("尋找現有資料來源").fill(progress.title);
  await db.getByRole("button", { name: progress.title, exact: true }).click();
  await db.getByRole("link", { name: tasks[0] }).waitFor();
  await db.getByRole("button", { name: "加入檢視分頁" }).click();
  await db.getByLabel("尋找已儲存的檢視").fill(completed.title);
  await db.getByRole("button", { name: completed.title, exact: true }).click();
  await db.getByRole("link", { name: tasks[2] }).waitFor();
  const completedTab = db.getByRole("tab", { name: completed.title });
  const progressTab = db.getByRole("tab", { name: progress.title });
  await completedTab.press("ArrowRight");
  assert.equal(await progressTab.getAttribute("aria-selected"), "true");
  assert.ok(await progressTab.evaluate((tab) => tab === document.activeElement));
  assert.ok(await progressTab.evaluate((tab) => tab.matches(":focus-visible")));
  assert.equal(await completedTab.evaluate((tab) => getComputedStyle(tab).cursor), "pointer");
  await db.getByRole("link", { name: tasks[1] }).waitFor();
  assert.equal(await db.getByLabel("每頁筆數").count(), 0);
  await capture(p, "inline-view-collapsed");
  const create = db.getByRole("button", { name: "新增資料列" });
  await create.click();
  const newTitle = db.getByRole("textbox", { name: "資料列標題" });
  await newTitle.press("Escape");
  assert.ok(await create.evaluate(button => button === document.activeElement));
  await create.click();
  await newTitle.fill("確認研究主題");
  await newTitle.press("Enter");
  const added = db.getByRole("link", { name: "確認研究主題", exact: true });
  await added.waitFor();
  const addedId = new URL(await added.evaluate(link => (link as HTMLAnchorElement).href)).searchParams.get("object");
  assert.equal(cli("object", "get", "--id", addedId!).properties?.[property.id], "In progress");
  const configButton = db.getByRole("button", { name: "內嵌檢視設定", exact: true });
  await configButton.click();
  const config = db.getByRole("dialog", { name: "內嵌檢視設定" });
  assert.ok(await config.evaluate((popover) => popover === document.activeElement));
  await capture(p, "inline-settings");
  assert.equal((await config.boundingBox())?.width, 290);
  assert.equal(await config.getByLabel("每頁筆數").count(), 0);
  await config.getByRole("button", { name: /^版面/ }).click();
  await capture(p, "inline-settings-layout");
  await config.getByRole("button", { name: "清單", exact: true }).click();
  await config.getByRole("button", { name: "清單", pressed: true }).waitFor();
  assert.equal(cli("view", "get", "--id", progress.id).layout, "list");
  await config.getByRole("button", { name: "表格", exact: true }).click();
  await config.getByRole("button", { name: "表格", pressed: true }).waitFor();
  await p.keyboard.press("Escape");
  assert.ok(await config.getByRole("button", { name: /^版面/ }).evaluate((button) => button === document.activeElement));
  await config.getByRole("button", { name: /^屬性顯示/ }).click();
  await config.getByRole("button", { name: property.name, pressed: true, exact: true }).click();
  await config.getByRole("button", { name: property.name, pressed: false, exact: true }).waitFor();
  assert.deepEqual(cli("view", "get", "--id", progress.id).columns ?? [], []);
  await config.getByRole("button", { name: property.name, pressed: false, exact: true }).click();
  await config.getByRole("button", { name: property.name, pressed: true, exact: true }).waitFor();
  const fieldName = `Priority ${key().slice(0, 8)}`;
  await config.getByRole("button", { name: "新增屬性", exact: true }).click();
  await config.getByLabel("欄位名稱").fill(fieldName);
  await config.getByLabel("欄位型別").selectOption("number");
  await config.getByRole("button", { name: "建立欄位" }).click();
  await config.getByRole("button", { name: fieldName, pressed: true, exact: true }).waitFor();
  await db.getByRole("columnheader", { name: fieldName, exact: true }).waitFor();
  assert.equal(cli("view", "get", "--id", progress.id).columns.length, 2);
  await config.getByRole("button", { name: "返回檢視設定" }).click();
  await config.getByRole("button", { name: "更多設定", exact: true }).click();
  const nameInput = config.getByLabel("檢視名稱");
  const newViewName = `Renamed ${progress.title}`;
  await nameInput.fill(newViewName);
  await config.getByRole("button", { name: "更名", exact: true }).click();
  await db.getByRole("tab", { name: newViewName, exact: true }).waitFor();
  assert.equal(cli("view", "get", "--id", progress.id).title, newViewName);
  await nameInput.fill(progress.title);
  await config.getByRole("button", { name: "更名", exact: true }).click();
  await progressTab.waitFor();
  await config.getByLabel("每頁筆數").fill("1");
  await config.getByRole("button", { name: "下一頁" }).click();
  await config.getByRole("button", { name: "上一頁" }).click();
  await config.getByLabel("每頁筆數").fill("25");
  await config.getByRole("button", { name: "複製區塊 ID" }).waitFor();
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  assert.equal(await config.count(), 0);
  assert.ok(await configButton.evaluate((button) => button === document.activeElement));
  await db.getByRole("button", { name: "內嵌檢視設定", exact: true }).click();
  await config.getByRole("button", { name: "完成", exact: true }).click();
  assert.equal(await db.getByLabel("每頁筆數").count(), 0);
  await db.getByRole("button", { name: "搜尋檢視資料列" }).click();
  await db.getByLabel("搜尋資料列").fill("seminar");
  await db.getByRole("link", { name: tasks[1] }).waitFor();
  assert.equal(await db.getByRole("link", { name: tasks[0] }).count(), 0);
  await db.getByLabel("搜尋資料列").fill("");
  await configButton.click();
  await config.getByRole("button", { name: "分組", exact: true }).click();
  await config.getByLabel("本頁依欄位分組").selectOption(property.id);
  await config.getByLabel("本頁依欄位分組").locator(`option[value="${property.id}"]:checked`).waitFor({ state: "attached" });
  assert.equal(cli("view", "get", "--id", progress.id).groupBy, property.id);
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await db
    .getByRole("rowheader", { name: "In progress" })
    .or(db.locator("[scope=rowgroup]").filter({ hasText: "In progress" }))
    .first()
    .waitFor();
  const group = db.getByRole("button", {name: "In progress", exact: true});
  await group.press("Space");
  assert.equal(await group.getAttribute("aria-expanded"), "false");
  await added.waitFor({state: "hidden"});
  await group.press("Enter");
  await added.waitFor();
  await db.getByRole("button", {name: "新增頁面"}).click();
  await newTitle.press("Escape");
  await capture(p, "inline-view");
  const sortButton = db.getByRole("button", { name: "排序檢視" });
  await sortButton.click();
  const sort = db.getByRole("dialog", { name: "排序檢視" });
  await sort.getByRole("button", { name: "新增排序" }).click();
  await sort.getByLabel("排序欄位").selectOption(property.id);
  await sort.getByLabel("順序").selectOption("desc");
  await sort.getByRole("button", { name: "儲存檢視設定" }).click();
  await sort.waitFor({ state: "hidden" });
  assert.ok(await sortButton.evaluate((button) => button === document.activeElement));

  const filterButton = db.getByRole("button", { name: "篩選檢視" });
  const filter = db.getByRole("dialog", { name: "篩選檢視" });
  await filterButton.click();
  await capture(p, "inline-filter");
  await filter.getByLabel("條件值").fill("Done");
  await filter.getByRole("button", { name: "儲存檢視設定" }).click();
  await filter.waitFor({ state: "hidden" });
  await db.getByRole("link", { name: tasks[2] }).waitFor();
  assert.equal(await db.getByRole("link", { name: tasks[1] }).count(), 0);

  await filterButton.click();
  await filter.getByLabel("條件值").fill("In progress");
  await filter.getByRole("button", { name: "儲存檢視設定" }).click();
  await filter.waitFor({ state: "hidden" });
  await db.getByRole("link", { name: tasks[1] }).waitFor();
  const persisted = cli<{ groupBy?: string; query: { filters: unknown; sort: unknown } }>("view", "get", "--id", progress.id);
  assert.deepEqual(persisted.query.filters, [{ propertyId: property.id, op: "eq", value: "In progress" }]);
  assert.deepEqual(persisted.query.sort, [{ propertyId: property.id, direction: "desc" }]);
  assert.equal(persisted.groupBy, property.id);

  const other = await openObject(browser, note);
  const mirror = other.getByRole("region", { name: "內嵌檢視" });
  await mirror.getByRole("tab", { name: completed.title }).waitFor();
  await mirror.getByRole("link", { name: tasks[0] }).waitFor();
  await mirror.getByRole("button", { name: "In progress", exact: true, expanded: true }).waitFor();
  cli(
    "object",
    "update",
    "--id",
    records[0].id,
    "--version",
    String(records[0].version),
    "--properties",
    JSON.stringify({ [property.id]: "Done" }),
    "--key",
    key(),
  );
  await mirror.getByRole("button", { name: "重新整理內嵌檢視" }).click();
  await mirror.getByRole("link", { name: tasks[0] }).waitFor({ state: "hidden" });
  await mirror.getByRole("tab", { name: completed.title }).click();
  await mirror.getByRole("link", { name: tasks[0] }).waitFor();
  await other.reload();
  await mirror.getByRole("tab", { name: completed.title, selected: true }).waitFor();
  assert.equal(await mirror.getByRole("tab").count(), 2);
  await mirror.getByRole("tab", { name: progress.title }).click();
  const inlineUrl = other.url();
  const row = mirror.getByRole("link", { name: tasks[1], exact: true });
  await row.press("Enter");
  const peek = other.getByRole("dialog", { name: tasks[1], exact: true });
  const peekEditor = peek.getByRole("textbox", { name: "正文", exact: true });
  await peekEditor.waitFor();
  assert.equal(other.url(), inlineUrl);
  await peek.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
  await peekEditor.click();
  await other.keyboard.press("/");
  await peek.getByRole("listbox", { name: "插入區塊", exact: true }).getByRole("option", { name: "大標題", exact: true }).click();
  await other.keyboard.insertText("小組討論提綱");
  await peekEditor.getByRole("heading", { name: "小組討論提綱", exact: true, level: 1 }).waitFor();
  await peek.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
  await capture(other, "object-peek");
  await other.keyboard.press("Escape");
  await peekEditor.locator("[data-block-selected]").waitFor();
  await other.keyboard.press("Escape");
  await peekEditor.locator("[data-block-selected]").waitFor({ state: "hidden" });
  await peek.getByRole("button", { name: "關閉側邊預覽", exact: true }).focus();
  await other.keyboard.press("Escape");
  await peek.waitFor({ state: "hidden" });
  assert.ok(await row.evaluate(el => el === document.activeElement));
  const mobile = await openObject(browser, note, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  const mobileView = mobile.getByRole("region", { name: "內嵌檢視" });
  await mobileView.getByRole("link", { name: tasks[1] }).waitFor();
  await capture(mobile, "inline-view-mobile");
  await mobileView.getByRole("button", { name: "內嵌檢視設定", exact: true }).tap();
  const mobileSettings = mobileView.getByRole("dialog", { name: "內嵌檢視設定" });
  await mobileSettings.getByRole("button", { name: "更多設定", exact: true }).tap();
  await mobileSettings.getByLabel("每頁筆數").waitFor();
  await mobileSettings.getByRole("button", { name: "重新整理內嵌檢視" }).waitFor();
  await mobileSettings.getByRole("button", { name: "開啟原始檢視" }).waitFor();
  assert.equal(await mobileSettings.evaluate((popover) => getComputedStyle(popover).animationName), "none");
  const width = await mobile.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }));
  const settings = await mobileSettings.boundingBox();
  assert.ok(width.document <= width.viewport, JSON.stringify(width));
  assert.ok(settings && settings.x >= 0 && settings.x + settings.width <= width.viewport, JSON.stringify(settings));
  console.log(`Mobile inline settings ${JSON.stringify({ ...width, settings })}`);
  await mobileSettings.getByRole("button", { name: "返回檢視設定" }).tap();
  await capture(mobile, "inline-settings-mobile");
  await mobileSettings.getByRole("button", { name: "完成", exact: true }).tap();
  await mobileView.getByRole("link", { name: tasks[1], exact: true }).tap();
  const mobilePeek = mobile.getByRole("dialog", { name: tasks[1], exact: true });
  await mobilePeek.getByRole("heading", { name: "小組討論提綱", exact: true, level: 1 }).waitFor();
  assert.equal(new URL(mobile.url()).searchParams.get("object"), note.id);
  await capture(mobile, "object-peek-mobile");
  await mobilePeek.getByRole("button", { name: "開啟完整頁面", exact: true }).tap();
  await mobilePeek.waitFor({ state: "hidden" });
  await mobile.getByRole("heading", { name: tasks[1], exact: true }).waitFor();
  assert.equal(new URL(mobile.url()).searchParams.get("object"), records[1].id);
  console.log("PASS: inline View tabs, shared block, persisted references, refreshed CLI values and desktop/mobile row peek");
} finally {
  await browser.close();
}
