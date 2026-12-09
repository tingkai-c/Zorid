import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import type { ObjectIcon } from "../core/src";
import { cli, openObject, type TestObject } from "./client";

type IconObject = TestObject & { icon?: ObjectIcon };
const document = cli<IconObject>("object", "create", "--title", "圖示測試 " + crypto.randomUUID().slice(0, 8),
  "--key", crypto.randomUUID());
const read = () => cli<IconObject>("object", "get", "--id", document.id).icon;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGPQyV1FU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAJ8IDEwIP6HeAAAAAElFTkSuQmCC", "base64");
const browser = await chromium.launch();

async function capture(page: Page, size: string) {
  const directory = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `zorid-page-icons-${size}.png`), animations: "disabled" });
}

try {
  const page = await openObject(browser, document, { viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  const addIcon = page.getByRole("button", { name: "新增頁面圖示", exact: true });
  const changeIcon = page.getByRole("button", { name: "變更頁面圖示", exact: true });
  const picker = page.getByRole("dialog", { name: "頁面圖示" });
  const tab = page.getByRole("tab", { name: document.title, exact: true });
  const sidebar = page.getByRole("region", { name: "物件", exact: true }).getByRole("link", { name: document.title, exact: true });
  await addIcon.press("Enter");
  await picker.waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await addIcon.click();
  await picker.getByRole("button", { name: "靈感", exact: true }).click();
  await picker.waitFor({ state: "hidden" });
  await changeIcon.locator(".page-icon-glyph").waitFor();
  await tab.locator(".page-icon-glyph").waitFor();
  await sidebar.locator(".page-icon-glyph").waitFor();
  assert.deepEqual(read(), { kind: "emoji", value: "💡" });

  await changeIcon.click();
  await picker.getByRole("textbox", { name: "自訂表情符號" }).fill("👩🏽‍💻");
  await picker.getByRole("button", { name: "套用", exact: true }).click();
  await picker.waitFor({ state: "hidden" });
  assert.deepEqual(read(), { kind: "emoji", value: "👩🏽‍💻" });

  await changeIcon.click();
  await picker.getByRole("button", { name: "Lucide 圖示" }).click();
  await capture(page, "desktop");
  await picker.getByRole("button", { name: "書籍", exact: true }).click();
  await picker.waitFor({ state: "hidden" });
  await tab.locator(".lucide-book-open").waitFor();
  assert.deepEqual(read(), { kind: "lucide", value: "book-open" });

  await changeIcon.click();
  await picker.locator('input[type="file"]').setInputFiles({ name: "圖示.png", mimeType: "image/png", buffer: png });
  await picker.waitFor({ state: "hidden" });
  await changeIcon.locator("img").waitFor();
  await tab.locator("img").waitFor();
  await sidebar.locator("img").waitFor();
  assert.equal(read()?.kind, "image");

  await page.reload();
  await changeIcon.locator("img").waitFor();
  assert.equal(await changeIcon.locator("img").evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth)), 32);

  await page.setViewportSize({ width: 390, height: 844 });
  await changeIcon.click();
  await picker.waitFor();
  await capture(page, "narrow");
  await picker.getByRole("button", { name: "移除", exact: true }).click();
  await picker.waitFor({ state: "hidden" });
  await addIcon.waitFor();
  await tab.locator("img").waitFor({ state: "detached" });
  assert.equal(read(), undefined);
  console.log("Page icons round-trip verified for emoji, Lucide, uploaded image, and removal.");
} finally {
  await browser.close();
}
