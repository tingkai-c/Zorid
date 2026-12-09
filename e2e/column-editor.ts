import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { cli, openObject } from "./client";

const body = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const synced = (page: Page) => page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
const rows = (page: Page) => body(page).locator(":scope > [data-column-list]");
const columns = (row: Locator) => row.locator(":scope > [data-column]");
const byID = (page: Page, id: string) => body(page).locator(`[data-block-id="${id}"]`);
const renderedBlock = (page: Page, id: string, text: string) => byID(page, id).filter({ hasText: text }).waitFor();

async function capture(page: Page, suffix: string) {
  const dir = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `zorid-column-editor-${suffix}.png`), animations: "disabled" });
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  assert.ok(box, `Expected bounds for ${locator}`);
  return box;
}

async function atEnd(block: Locator) {
  await block.click();
  await block.evaluate(el => getSelection()?.collapse(el, el.childNodes.length));
}

async function drag(page: Page, source: Locator, target: Locator, placement: "right" | "below", screenshot?: string) {
  await source.hover();
  const grip = await bounds(page.getByRole("button", { name: "區塊操作", exact: true }));
  const box = await bounds(target);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    placement === "right" ? box.x + box.width - 3 : box.x + box.width / 2,
    placement === "right" ? box.y + box.height / 2 : box.y + box.height - 2,
    { steps: 16 },
  );
  const axis = placement === "right" ? "vertical" : "horizontal";
  await page.locator(`[data-block-drop-indicator][data-drop-axis="${axis}"]`).waitFor();
  if (screenshot) await capture(page, screenshot);
  await page.mouse.up();
}

function assertColumn(page: Page, row: number, column: number, ids: string[]) {
  const selector = ids.map(id => `[data-block-id="${id}"]`).join(" + ");
  return columns(rows(page).nth(row)).nth(column).locator(`:scope > ${selector}`).waitFor();
}

const browser = await chromium.launch();
try {
  const fixture = cli("object", "create", "--title", "展覽規劃 · 場地與時程", "--key", crypto.randomUUID());
  const author = await openObject(browser, fixture, { viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  const peer = await openObject(browser, fixture, { viewport: { width: 1440, height: 960 } });
  await Promise.all([synced(author), synced(peer)]);
  await body(author).click();
  const content = ["展覽動線", "展品選件", "安排現場導覽", "確認印刷交期"];
  for (const [index, label] of content.entries()) {
    if (index) await author.keyboard.press("Enter");
    await author.keyboard.insertText(label);
  }
  const rootBlocks = (page: Page) => body(page).locator(":scope > [data-block-id]:not([data-column-list])");
  await rootBlocks(peer).filter({ hasText: content[3] }).waitFor();
  const ids = await rootBlocks(peer).evaluateAll(elements => elements.map(el => el.getAttribute("data-block-id") ?? ""));
  assert.equal(ids.length, content.length);
  assert.ok(ids.every(Boolean));
  const [left, right, first, second] = ids;
  const a = (id: string) => byID(author, id);

  await drag(author, a(right), a(left), "right", "edge-drop");
  for (const page of [author, peer]) {
    await assertColumn(page, 0, 0, [left]);
    await assertColumn(page, 0, 1, [right]);
  }
  const [leftBox, rightBox] = await Promise.all([bounds(a(left)), bounds(a(right))]);
  assert.ok(leftBox.x + leftBox.width < rightBox.x, "Desktop lays out both columns side by side");

  // Drag a genuine text range, then replace it with a whole-block selection.
  const text = await a(left).evaluate((el) => {
    const range = document.createRange();
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    if (!text) throw new Error("Expected a text node");
    range.selectNodeContents(text);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
  await author.mouse.move(text.x + 1, text.y + text.height / 2);
  await author.mouse.down();
  await author.mouse.move(text.x + text.width - 1, text.y + text.height / 2, { steps: 8 });
  await author.mouse.up();
  assert.equal(await author.evaluate(() => getSelection()?.toString()), content[0]);
  assert.equal(await body(author).locator("[data-block-selected]").count(), 0);
  await capture(author, "native-text");

  await a(first).click();
  await author.keyboard.press("Escape");
  await a(second).click({ modifiers: ["Shift"] });
  const selected = body(author).locator("[data-block-selected]");
  await selected.nth(1).waitFor();
  assert.deepEqual(await selected.evaluateAll(elements => elements.map(el => el.getAttribute("data-block-id"))), [first, second]);
  assert.equal(await author.evaluate(() => getSelection()?.toString()), "");
  const selectionColors = await selected.evaluateAll(elements => elements.map(el => getComputedStyle(el).backgroundColor));
  assert.equal(selectionColors[0], selectionColors[1]);
  const fill = selectionColors[0].match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
  assert.ok(fill, `Expected a visible block selection, found ${selectionColors[0]}`);
  const [, red, green, blue, alpha] = fill;
  assert.ok(Number(alpha ?? 1) > 0 && Number(blue) > Math.max(Number(red), Number(green)));
  await capture(author, "block-selection");

  await drag(author, a(second), a(right), "below");
  await assertColumn(peer, 0, 1, [right, first, second]);
  await atEnd(byID(peer, first));
  await peer.keyboard.insertText("與志工交接");
  await renderedBlock(author, first, "安排現場導覽與志工交接");
  await author.keyboard.press("Control+z");
  await rootBlocks(peer).filter({ hasText: "安排現場導覽與志工交接" }).waitFor();
  assert.deepEqual(await rootBlocks(peer).evaluateAll(elements => elements.map(el => el.getAttribute("data-block-id")).filter(Boolean)), [first, second]);
  await assertColumn(peer, 0, 1, [right]);

  await a(right).click();
  await author.keyboard.press("Escape");
  await a(right).and(selected).waitFor();
  const selectedRight = await bounds(a(right));
  const rightColumn = await bounds(columns(rows(author).first()).nth(1));
  assert.ok(Math.abs(selectedRight.width - rightColumn.width) < 1);
  assert.equal(await a(right).evaluate(el => getComputedStyle(el, "::before").content), "none");

  await atEnd(a(second));
  await author.keyboard.press("Enter");
  await author.keyboard.press("/");
  await author.getByRole("option", { name: "3 欄", exact: true }).click();
  const slashColumns = columns(rows(author).nth(1));
  await slashColumns.nth(2).waitFor();
  assert.equal(await slashColumns.count(), 3);
  await author.keyboard.insertText("策展");
  await slashColumns.nth(0).filter({ hasText: "策展" }).waitFor();
  const peerSlashColumns = columns(rows(peer).nth(1));
  await peerSlashColumns.nth(0).filter({ hasText: "策展" }).waitFor();
  await slashColumns.nth(1).locator("p").click();
  const cdp = await author.context().newCDPSession(author);
  await cdp.send("Input.imeSetComposition", { text: "ㄕ", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "時程" });
  await peerSlashColumns.nth(1).filter({ hasText: "時程" }).waitFor();
  await slashColumns.nth(2).locator("p").click();
  await author.keyboard.insertText("支援");
  await peerSlashColumns.nth(2).filter({ hasText: "支援" }).waitFor();

  await a(left).hover();
  const divider = author.getByRole("separator", { name: "調整第 1、2 欄寬度", exact: true }).first();
  const handle = await bounds(divider);
  const widthBefore = (await bounds(a(left))).width;
  await author.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await author.mouse.down();
  await author.mouse.move(handle.x + handle.width / 2 + 92, handle.y + handle.height / 2, { steps: 12 });
  await author.mouse.up();
  const widthAfter = (await bounds(a(left))).width;
  assert.ok(widthAfter > widthBefore + 30, "Pointer resize grows the leading column");
  await peer.waitForFunction(({ id, width }) =>
    Math.abs((document.querySelector(`[data-block-id="${id}"]`)?.getBoundingClientRect().width ?? 0) - width) < 1,
    { id: left, width: widthAfter },
  );
  await divider.focus();
  await divider.press("ArrowLeft");
  const keyboardWidth = (await bounds(a(left))).width;
  assert.ok(keyboardWidth < widthAfter, "A focused divider responds to arrow keys");
  await Promise.all([synced(author), synced(peer)]);
  await capture(author, "desktop");

  // Read through a fresh browser context with no cached Yjs state.
  const reopened = await openObject(browser, fixture, { viewport: { width: 1440, height: 960 } });
  await synced(reopened);
  await assertColumn(reopened, 0, 0, [left]);
  await assertColumn(reopened, 0, 1, [right]);
  await renderedBlock(reopened, first, "安排現場導覽與志工交接");
  assert.deepEqual(await columns(rows(reopened).nth(1)).allTextContents(), ["策展", "時程", "支援"]);
  assert.ok(Math.abs((await bounds(byID(reopened, left))).width - keyboardWidth) < 1);

  const narrow = await openObject(browser, fixture, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await assertColumn(narrow, 0, 1, [right]);
  const [narrowLeft, narrowRight] = await Promise.all([bounds(byID(narrow, left)), bounds(byID(narrow, right))]);
  assert.ok(Math.abs(narrowLeft.x - narrowRight.x) < 1 && narrowRight.y > narrowLeft.y);
  assert.ok(await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.equal(await narrow.locator(".body-column-resizer").count(), 0);
  await capture(narrow, "narrow");
  console.log("PASS: edge and slash columns, Chinese composition, native text and block selection, group move and undo preserving remote edits, pointer and keyboard resizing, peer synchronization, persistence and narrow stacking");
} finally {
  await browser.close();
}
