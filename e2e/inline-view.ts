import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { cli, openObject } from "./client";
import { join } from "node:path";

const key = () => crypto.randomUUID();
const object = (title: string) => cli("object", "create", "--title", title, "--key", key());
const note = object("Research notebook");
const property = cli("property", "create", "--name", "Status", "--type", "text", "--key", key());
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
  const dir = process.env.KLAC_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (dir) await page.screenshot({ path: join(dir, `klac-phase3-${name}.png`), animations: "disabled" });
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
  await p.getByRole("option", { name: /內嵌檢視/ }).click();
  const db = p.getByRole("region", { name: "內嵌檢視" });
  await db.getByRole("button", { name: progress.title, exact: true }).click();
  await db.getByRole("link", { name: tasks[0] }).waitFor();
  await db.getByRole("button", { name: "加入檢視分頁" }).click();
  await db.getByRole("button", { name: completed.title, exact: true }).click();
  await db.getByRole("link", { name: tasks[2] }).waitFor();
  await db.getByRole("tab", { name: progress.title }).click();
  await db.getByRole("link", { name: tasks[1] }).waitFor();
  assert.equal(await db.getByLabel("每頁筆數").count(), 0);
  await capture(p, "inline-view-collapsed");
  await db.getByRole("button", { name: "內嵌檢視設定", exact: true }).click();
  const config = db.getByRole("group", { name: "內嵌檢視設定" });
  await config.getByLabel("每頁筆數").fill("1");
  await config.getByRole("button", { name: "下一頁" }).click();
  await config.getByRole("button", { name: "上一頁" }).click();
  await config.getByLabel("每頁筆數").fill("25");
  await config.getByRole("button", { name: "複製區塊 ID" }).waitFor();
  await capture(p, "inline-settings");
  await p.keyboard.press("Escape");
  assert.equal(await config.count(), 0);
  await db.getByRole("button", { name: "內嵌檢視設定", exact: true }).click();
  await config.getByRole("button", { name: "完成", exact: true }).click();
  assert.equal(await db.getByLabel("每頁筆數").count(), 0);
  await db.getByRole("button", { name: "搜尋檢視資料列" }).click();
  await db.getByLabel("搜尋資料列").fill("seminar");
  await db.getByRole("link", { name: tasks[1] }).waitFor();
  assert.equal(await db.getByRole("link", { name: tasks[0] }).count(), 0);
  await db.getByLabel("搜尋資料列").fill("");
  await db.getByRole("button", { name: "檢視分組" }).click();
  await db.getByLabel("本頁依欄位分組").selectOption(property.id);
  await db.getByRole("button", { name: "檢視分組" }).click();
  await db
    .getByRole("rowheader", { name: "In progress" })
    .or(db.locator("[scope=rowgroup]").filter({ hasText: "In progress" }))
    .first()
    .waitFor();
  await capture(p, "inline-view");
  const other = await openObject(browser, note);
  const mirror = other.getByRole("region", { name: "內嵌檢視" });
  await mirror.getByRole("tab", { name: completed.title }).waitFor();
  await mirror.getByRole("link", { name: tasks[0] }).waitFor();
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
  await mirror.getByRole("tab", { name: completed.title }).waitFor();
  assert.equal(await mirror.getByRole("tab").count(), 2);
  const mobile = await openObject(browser, note, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mobileView = mobile.getByRole("region", { name: "內嵌檢視" });
  await mobileView.getByRole("link", { name: tasks[1] }).waitFor();
  await capture(mobile, "inline-view-mobile");
  await mobileView.getByRole("button", { name: "內嵌檢視設定", exact: true }).tap();
  const mobileSettings = mobileView.getByRole("group", { name: "內嵌檢視設定" });
  await mobileSettings.getByLabel("每頁筆數").waitFor();
  const width = await mobile.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }));
  const settings = await mobileSettings.boundingBox();
  assert.ok(width.document <= width.viewport, JSON.stringify(width));
  assert.ok(settings && settings.x >= 0 && settings.x + settings.width <= width.viewport, JSON.stringify(settings));
  console.log(`Mobile inline settings ${JSON.stringify({ ...width, settings })}`);
  await capture(mobile, "inline-settings-mobile");
  console.log("PASS: inline View tabs, shared block, persisted references and refreshed CLI values");
} finally {
  await browser.close();
}
