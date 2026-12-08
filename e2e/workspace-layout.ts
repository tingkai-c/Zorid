import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { cli, openObject } from "./client";

const browser = await chromium.launch();
try {
  const fixture = cli("object", "create", "--title", "田野研究專案", "--key", crypto.randomUUID());
  const target = cli("object", "create", "--title", "訪談筆記與研究摘要", "--key", crypto.randomUUID());
  for (let index = 1; index <= 18; index++) {
    cli("object", "create", "--title", `訪談紀錄 ${index}`, "--key", crypto.randomUUID());
  }
  const page = await openObject(browser, fixture);
  await page.setViewportSize({ width: 900, height: 640 });

  const sidebar = page.getByRole("complementary", { name: "物件側欄", exact: true });
  const navigation = sidebar.locator(".sidebar-scroll");
  await navigation.locator("[data-sidebar-object]").nth(19).waitFor({ state: "attached" });
  assert.ok(await navigation.evaluate(el => el.scrollHeight > el.clientHeight));
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 640, "short page gained the sidebar's overflow");
  await navigation.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await navigation.evaluate(el => el.scrollTop > 0));
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await navigation.evaluate(el => { el.scrollTop = 0; });
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await page.getByRole("complementary").count(), 1);
  const separator = page.getByRole("separator", { name: "調整物件側欄寬度" });
  const before = await sidebar.boundingBox();
  const handle = await separator.boundingBox();
  assert.ok(before && handle);
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 42, y, { steps: 8 });
  await page.mouse.up();
  const resized = await sidebar.boundingBox();
  assert.ok(resized && resized.width >= before.width + 20, "the sidebar did not get wider");
  await page.getByRole("button", { name: "收合物件側欄", exact: true }).click();
  const expand = page.getByRole("button", { name: "展開物件側欄", exact: true });
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  await separator.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("complementary").count(), 0);
  await expand.focus();
  await page.keyboard.press("Control+k");
  const collapsedPalette = page.getByRole("dialog", { name: "工作空間指令" });
  await collapsedPalette.waitFor();
  await page.keyboard.press("Escape");
  await collapsedPalette.waitFor({ state: "hidden" });
  assert.ok(await expand.evaluate(el => el === document.activeElement));

  await page.reload();
  await expand.waitFor();
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  await expand.click();
  await separator.waitFor();
  const restored = await sidebar.boundingBox();
  assert.ok(restored && Math.abs(restored.width - resized.width) <= 1, "the sidebar lost its width after reload");
  const directory = page.getByRole("region", { name: "物件", exact: true });
  const rows = directory.getByRole("link");
  await rows.nth(1).waitFor();
  const order = () => rows.evaluateAll(links => links.map(link => link.getAttribute("href")));
  const originalOrder = await order();
  const expectedOrder = [originalOrder[1], originalOrder[0], ...originalOrder.slice(2)];
  const secondID = new URL(originalOrder[1]!, page.url()).searchParams.get("object");
  const moving = directory.locator(`[data-sidebar-object="${secondID}"]`).getByRole("button");
  await moving.hover();
  const grip = await moving.boundingBox();
  const first = await rows.first().boundingBox();
  assert.ok(grip && first);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2, first.y + 3, { steps: 8 });
  await page.mouse.up();
  assert.deepEqual(await order(), expectedOrder);
  await page.reload();
  await rows.first().waitFor();
  assert.deepEqual(await order(), expectedOrder);
  await moving.press("ArrowDown");
  assert.deepEqual(await order(), originalOrder);

  const heading = page.getByRole("heading", { name: fixture.title, exact: true });
  await heading.waitFor();
  const palette = page.getByRole("dialog", { name: "工作空間指令" });
  const search = palette.getByRole("combobox", { name: "搜尋指令" });
  const opener = page.getByRole("button", { name: "工作空間指令", exact: true });
  await opener.focus();
  await page.keyboard.press("/");
  await palette.waitFor();
  assert.ok(await search.evaluate(el => el === document.activeElement));
  await search.fill(target.title);
  const option = palette.getByRole("option", { name: target.title, exact: true });
  await option.waitFor();
  await search.press("ArrowDown");
  for (let attempts = 0; attempts < 25 && (await option.getAttribute("aria-selected")) !== "true"; attempts++) {
    await search.press("ArrowDown");
  }
  assert.equal(await option.getAttribute("aria-selected"), "true");
  const preview = palette.getByRole("complementary", { name: "物件預覽" });
  const previewToggle = palette.getByRole("button", { name: "切換預覽", exact: true });
  if (!await preview.isVisible()) await previewToggle.press("Enter");
  await preview.getByText(target.title, { exact: true }).waitFor();
  await capture(page, "object-palette");
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "工作空間指令");
  await page.keyboard.press("/");
  await search.fill(target.title);
  await option.waitFor();
  await search.press("Enter");
  await page.getByRole("heading", { name: target.title, exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("object"), target.id);
  await page.setViewportSize({ width: 390, height: 844 });
  await expand.waitFor();
  assert.equal(await sidebar.isVisible(), false, "the mobile editor opens at full width");
  const editor = page.getByRole("textbox", { name: "正文", exact: true });
  await editor.click();
  await page.keyboard.insertText("訪談觀察");
  await editor.press("Enter");
  await page.keyboard.insertText("整理受訪者對資料搜尋的描述，保留原話與脈絡。");
  await editor.getByText("整理受訪者對資料搜尋的描述，保留原話與脈絡。").waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByText("已同步", { exact: true }).waitFor();
  await capture(page, "mobile-editor");
  await page.setViewportSize({ width: 1440, height: 900 });
  await sidebar.waitFor();
  await capture(page, "workspace-editor");
  console.log("PASS: single sidebar drags, collapses and restores saved width, directory drag and keyboard reordering persist, palette previews and opens an object by keyboard, mobile layout fits");
} finally {
  await browser.close();
}

async function capture(page: Page, suffix: string) {
  const dir = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `zorid-phase3-${suffix}.png`) });
}
