import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { cli, openObject } from "./client";

const key = () => crypto.randomUUID();
const body = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const menu = (page: Page) => page.getByRole("listbox", { name: "插入區塊" });
const status = (page: Page) => page.locator('[data-body-sync="synced"]');
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const nodeIDs = (nodes: Locator) => nodes.evaluateAll(elements => elements.map(el => el.getAttribute("data-block-id")));
const actions = (page: Page) => page.getByRole("dialog", { name: "區塊操作", exact: true });

async function capture(page: Page, suffix: string) {
  const dir = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `zorid-phase3-${suffix}.png`), animations: "disabled" });
}

async function openSlash(page: Page) {
  await page.keyboard.press("/");
  await menu(page).waitFor();
}

function option(page: Page, name: string) {
  return menu(page).getByRole("option", { name, exact: true });
}

async function choose(page: Page, name: string) {
  await openSlash(page);
  await option(page, name).click();
  await menu(page).waitFor({ state: "hidden" });
}

async function runBlockAction(page: Page, block: Locator, name: string) {
  await block.hover();
  await button(page, "區塊操作").click();
  await actions(page).getByRole("button", { name, exact: true }).click();
  await actions(page).waitFor({ state: "hidden" });
}

async function keyboardChoose(page: Page, name: string) {
  const choices = menu(page).getByRole("option");
  const count = await choices.count();
  for (let index = 0; index < count; index++) {
    const active = menu(page).getByRole("option", { selected: true });
    if (await option(page, name).and(active).count()) {
      await page.keyboard.press("Enter");
      await menu(page).waitFor({ state: "hidden" });
      return;
    }
    await page.keyboard.press("ArrowDown");
  }
  throw new Error(`Cannot reach slash option ${name}`);
}

async function textIn(locator: Locator, text: string) {
  await locator.filter({ hasText: text }).waitFor();
}

async function paste(page: Page, text: string) {
  await body(page).evaluate((editor, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

async function richBlocks(browser: Browser) {
  const rich = cli("object", "create", "--title", "田野訪談 · 整理筆記", "--key", key());
  const richPage = await openObject(browser, rich);
  await richPage.setViewportSize({ width: 1440, height: 1080 });
  const richEditor = body(richPage);
  await status(richPage).waitFor({ state: "attached" });
  await richEditor.click();
  for (const [command, tag, content] of [
    ["大標題", "h1", "從觀察到洞察"],
    ["中標題", "h2", "本週的訪談筆記"],
    ["小標題", "h3", "開場與紀錄"],
  ]) {
    await choose(richPage, command);
    await richPage.keyboard.insertText(content);
    await textIn(richEditor.locator(tag), content);
    await richPage.keyboard.press("Enter");
  }
  await richPage.keyboard.insertText("先確認");
  await richPage.keyboard.press("Enter");
  await richPage.keyboard.insertText("保留現場紀錄。");
  const paragraphs = richEditor.locator(":scope > p");
  await paragraphs.nth(1).waitFor();
  await paragraphs.evaluateAll(elements => {
    const start = document.createTreeWalker(elements[0], NodeFilter.SHOW_TEXT).nextNode();
    const end = document.createTreeWalker(elements[1], NodeFilter.SHOW_TEXT).nextNode();
    if (!start || !end) throw new Error("Expected text at both ends of the selection");
    getSelection()?.setBaseAndExtent(start, 0, end, end.textContent?.length ?? 0);
  });
  await paste(richPage, "先確認錄音同意。\n保留受訪者原話。\n");
  await textIn(richEditor.locator("p"), "先確認錄音同意。");
  await textIn(richEditor.locator("p"), "保留受訪者原話。");
  await choose(richPage, "引用");
  await richPage.keyboard.insertText("「先聽完故事，才知道自己該問什麼。」");
  await textIn(richEditor.locator("blockquote"), "先聽完故事");
  await richPage.keyboard.press("Enter");
  await choose(richPage, "編號清單");
  await richPage.keyboard.insertText("整理錄音時間戳");
  await richPage.keyboard.press("Enter");
  await richPage.keyboard.insertText("標記需要追問的段落");
  await textIn(richEditor.locator("ol li"), "標記需要追問的段落");
  await richPage.keyboard.press("Enter");
  await richPage.keyboard.press("Enter");
  await choose(richPage, "待辦清單");
  await richPage.keyboard.insertText("將逐字稿放入研究資料夾");
  const task = "將逐字稿放入研究資料夾";
  const checkbox = richEditor.getByRole("checkbox", { name: task, exact: true });
  await checkbox.waitFor();
  await richPage.keyboard.press("Enter");
  await richPage.keyboard.press("Enter");
  await choose(richPage, "分隔線");
  await richEditor.locator("hr").waitFor();
  await choose(richPage, "表格");
  const table = richEditor.getByRole("table");
  await table.waitFor();
  const cells = table.locator("td, th");
  for (const [index, label] of ["訪談對象", "下次追問", "社群組織者", "什麼時候開始參與？"].entries()) {
    await cells.nth(index).click();
    await richPage.keyboard.insertText(label);
  }
  await status(richPage).waitFor({ state: "attached" });
  const observer = await openObject(browser, rich);
  const observedCheck = body(observer).getByRole("checkbox", { name: task, exact: true, checked: false });
  await observedCheck.waitFor();
  const rows = table.getByRole("row");
  const count = await rows.count();
  const columns = await rows.first().locator("td, th").count();
  await rows.last().locator("td, th").last().click();
  await runBlockAction(richPage, rows.last().locator("td, th").last(), "新增列");
  await rows.nth(count).waitFor();
  await rows.last().locator("td, th").last().click();
  await runBlockAction(richPage, rows.last().locator("td, th").last(), "刪除列");
  await rows.nth(count).waitFor({ state: "detached" });
  await rows.last().locator("td, th").last().click();
  await runBlockAction(richPage, rows.last().locator("td, th").last(), "新增欄");
  await rows.first().locator("td, th").nth(columns).waitFor();
  await rows.last().locator("td, th").last().click();
  await runBlockAction(richPage, rows.last().locator("td, th").last(), "刪除欄");
  await rows.first().locator("td, th").nth(columns).waitFor({ state: "detached" });
  await table.getByText("訪談對象", { exact: true }).waitFor();
  await richEditor.locator(":scope > p").last().click();
  await choose(richPage, "程式碼");
  await richPage.keyboard.insertText("recording.startConsent();");
  await textIn(richEditor.locator("code, pre"), "recording.startConsent();");
  await checkbox.click({ position: { x: 7, y: 13 } });
  await richEditor.getByRole("checkbox", { name: task, exact: true, checked: true }).waitFor();
  await body(observer).getByRole("checkbox", { name: task, exact: true, checked: true }).waitFor();
  await status(richPage).waitFor({ state: "attached" });
  await richPage.reload();
  await richEditor.getByRole("checkbox", { name: task, exact: true, checked: true }).waitFor();
  assert.deepEqual(await richEditor.getByRole("checkbox").allTextContents(), [task]);
  await table.getByText("訪談對象", { exact: true }).waitFor();
  await textIn(richEditor.locator("code, pre"), "recording.startConsent();");
  assert.deepEqual((await paragraphs.allTextContents()).slice(0, 2),
    ["先確認錄音同意。", "保留受訪者原話。"]);
  await capture(richPage, "rich-editor");
  await richPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await richPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(richPage, "rich-editor-mobile");
}

async function contextualBlocks(browser: Browser, mobile: boolean) {
  const fixture = cli("object", "create", "--title", "區塊操作驗收", "--key", key());
  const page = await openObject(browser, fixture, mobile
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 900 } });
  const editor = body(page);
  const paragraphs = editor.locator(":scope > p");
  const grip = button(page, "區塊操作");
  const plus = button(page, "插入區塊");
  const activate = (locator: Locator) => mobile ? locator.tap() : locator.click();
  const reveal = (locator: Locator) => mobile ? locator.tap() : locator.hover();
  const device = mobile ? "mobile" : "desktop";
  await status(page).waitFor({ state: "attached" });
  await activate(editor);
  await page.keyboard.insertText("第一段訪談記錄");
  await editor.press("Enter");
  await page.keyboard.insertText("第二段訪談記錄");
  await textIn(paragraphs.nth(1), "第二段訪談記錄");
  const original = await nodeIDs(paragraphs);
  await reveal(paragraphs.first());
  await grip.waitFor();
  await capture(page, `block-gutter-${device}`);
  const from = await grip.boundingBox();
  const to = await paragraphs.nth(1).boundingBox();
  assert.ok(from && to);
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const target = { x: to.x + 10, y: to.y + to.height - 2 };
  const line = page.locator("[data-block-drop-indicator]");
  if (mobile) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [target] });
    await line.waitFor();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await line.waitFor();
    await page.mouse.up();
  }
  await textIn(paragraphs.first(), "第二段訪談記錄");
  assert.deepEqual(await nodeIDs(paragraphs), original.toReversed());

  await reveal(paragraphs.first());
  await activate(plus);
  await capture(page, `block-insert-${device}`);
  await activate(button(page, "大標題"));
  await page.keyboard.insertText("調整後的標題");
  await textIn(editor.locator(":scope > h1:nth-child(2)"), "調整後的標題");

  await reveal(editor.locator(":scope > h1"));
  await activate(grip);
  const blockMenu = actions(page);
  await blockMenu.waitFor();
  await capture(page, `block-actions-${device}`);
  await blockMenu.getByLabel("搜尋區塊操作", { exact: true }).fill("製作區塊副本");
  await activate(blockMenu.getByRole("button", { name: "製作區塊副本", exact: true }));
  await blockMenu.waitFor({ state: "hidden" });
  await textIn(editor.locator(":scope > h1:nth-child(3)"), "調整後的標題");
  const headings = editor.locator(":scope > h1");
  assert.equal(new Set(await nodeIDs(headings)).size, 2);
  await reveal(headings.last());
  await activate(grip);
  await activate(blockMenu.getByRole("button", { name: "刪除區塊", exact: true }));
  await headings.nth(1).waitFor({ state: "detached" });
  if (!mobile) {
    await reveal(paragraphs.first());
    await plus.click({ modifiers: ["Alt"] });
    await activate(button(page, "中標題"));
    await page.keyboard.insertText("插在前面");
    await textIn(editor.locator(":scope > h2:first-child"), "插在前面");
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.close();
}

async function blockSelection(browser: Browser) {
  const fixture = cli("object", "create", "--title", "活動訪談記錄", "--key", key());
  const page = await openObject(browser, fixture, { viewport: { width: 1440, height: 900 } });
  const editor = body(page);
  const blocks = editor.locator(":scope > [data-block-id]");
  const selected = editor.locator("[data-block-selected]");
  const grip = button(page, "區塊操作");
  await status(page).waitFor({ state: "attached" });
  await editor.click();
  const content = [
    ["p", "先確認訪談目標及受訪者的時間。"],
    ["h2", "本週的訪談重點"],
    ["p", "整理參與者提到的資訊查找方式。"],
    ["blockquote", "「希望前一晚就能看到完整時程。」"],
    ["p", "預約下週的場地，並確認錄音設備。"],
    ["h2", "後續安排"],
    ["p", "將共用筆記連結寄給小組成員。"],
  ];
  for (const [index, [tag, value]] of content.entries()) {
    if (index > 0) await editor.press("Enter");
    if (tag === "h2") await choose(page, "中標題");
    if (tag === "blockquote") await choose(page, "引用");
    await page.keyboard.insertText(value);
    await textIn(blocks.nth(index).and(editor.locator(tag)), value);
  }
  const original = await nodeIDs(blocks);
  assert.equal(original.length, content.length);
  assert.ok(original.every(Boolean));
  assert.equal(new Set(original).size, original.length);

  const block = (index: number) => editor.locator(`[data-block-id="${original[index]}"]`);
  const selectedIDs = () => nodeIDs(selected);
  function assertBlueOrNeutral(color: string) {
    const rgba = color.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
    assert.ok(rgba, `Expected a visible computed sRGB color, got ${color}`);
    const [, red, green, blue, alpha] = rgba;
    assert.ok(Number(alpha ?? 1) > 0 && Number(blue) >= Math.max(Number(red), Number(green)),
      `Expected a neutral or blue selection color, got ${color}`);
  }
  async function expectSelected(expected: (string | null)[], phase: string) {
    await selected.nth(expected.length - 1).waitFor();
    assert.deepEqual(await selectedIDs(), expected, phase);
    for (const style of await selected.evaluateAll(elements => elements.map(el => {
      const { backgroundColor, outlineStyle } = getComputedStyle(el);
      return { backgroundColor, outlineStyle };
    }))) {
      assertBlueOrNeutral(style.backgroundColor);
      assert.equal(style.outlineStyle, "none");
    }
    assert.equal(await editor.evaluate(el => getComputedStyle(el.closest(".object-body")!).outlineStyle), "none");
  }
  async function marquee(startIndex: number, endIndex: number, side: "left" | "right", screenshot?: string) {
    // Keep this fixed-range gesture away from the viewport's autoscroll zones.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    const first = await block(startIndex).boundingBox();
    const last = await block(endIndex).boundingBox();
    const bounds = await editor.boundingBox();
    const sheet = await page.getByRole("article").boundingBox();
    assert.ok(first && last && bounds && sheet);
    const x = side === "left" ? bounds.x - 64 : bounds.x + bounds.width + 24;
    assert.ok(x > sheet.x && x < sheet.x + sheet.width);
    const start = { x, y: first.y + first.height / 3 };
    const end = { x: side === "left" ? last.x + 118 : x, y: last.y + last.height * 2 / 3 };
    const viewport = page.viewportSize();
    assert.ok(viewport && start.y > 48 && end.y < viewport.height - 48);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 16 });
    const frame = page.locator("[data-block-marquee]");
    await frame.waitFor();
    const colors = await frame.evaluate(el => {
      const { backgroundColor, borderTopColor } = getComputedStyle(el);
      return [backgroundColor, borderTopColor];
    });
    colors.forEach(assertBlueOrNeutral);
    if (screenshot) await capture(page, screenshot);
    await page.mouse.up();
    await page.locator("[data-block-marquee]").waitFor({ state: "hidden" });
    await expectSelected(original.slice(startIndex, endIndex + 1), `${side} marquee ${startIndex}–${endIndex}`);
    assert.equal(await page.evaluate(() => getSelection()?.toString()), "");
  }
  async function dragBlock(fromIndex: number, toIndex: number, screenshot?: string) {
    await block(fromIndex).hover();
    const from = await grip.boundingBox();
    const to = await block(toIndex).boundingBox();
    assert.ok(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 30, to.y + to.height - 2, { steps: 14 });
    const indicator = page.locator("[data-block-drop-indicator]");
    await indicator.waitFor();
    assertBlueOrNeutral(await indicator.evaluate(el => getComputedStyle(el).backgroundColor));
    if (screenshot) await capture(page, screenshot);
    await page.mouse.up();
  }
  async function expectOrder(expected: (string | null)[]) {
    const selector = expected.map(id => `[data-block-id="${id}"]`).join(" + ");
    await editor.locator(`:scope > ${selector}`).waitFor();
    assert.deepEqual(await nodeIDs(blocks), expected);
  }
  async function expectServerOrder(expected: (string | null)[]) {
    const deadline = Date.now() + 10_000;
    let actual: (string | null)[];
    do {
      const { items } = cli<{ items: { id: string; depth: number }[] }>("block", "list", "--object", fixture.id);
      actual = items.filter(item => item.depth === 0).map(item => item.id);
      if (actual.join() === expected.join()) return;
      await Bun.sleep(50);
    } while (Date.now() < deadline);
    assert.deepEqual(actual, expected);
  }

  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const textBlock = await block(2).boundingBox();
  assert.ok(textBlock);
  const textY = textBlock.y + textBlock.height / 2;
  await page.mouse.move(textBlock.x + 4, textY);
  await page.mouse.down();
  await page.mouse.move(textBlock.x + 116, textY, { steps: 8 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => getSelection()?.toString().length));
  assert.equal(await selected.count(), 0);
  await page.keyboard.press("Escape");
  await expectSelected([original[2]], "Escape from text selection");
  await page.keyboard.press("Shift+ArrowUp");
  await expectSelected(original.slice(1, 3), "Shift+ArrowUp in block selection");
  await page.keyboard.press("Escape");
  await selected.first().waitFor({ state: "hidden" });

  const crossBlockEnd = await block(4).boundingBox();
  assert.ok(crossBlockEnd);
  await page.mouse.move(textBlock.x + 4, textY);
  await page.mouse.down();
  await page.mouse.move(crossBlockEnd.x + 90, crossBlockEnd.y + crossBlockEnd.height / 2, { steps: 14 });
  await expectSelected(original.slice(2, 5), "dragging across siblings from within text");
  assert.equal(await page.evaluate(() => getSelection()?.toString()), "");
  await page.mouse.up();
  await expectSelected(original.slice(2, 5), "selection after releasing the mouse");
  assert.equal(await page.evaluate(() => getSelection()?.toString()), "");
  await page.keyboard.press("Escape");
  await selected.first().waitFor({ state: "hidden" });

  await marquee(1, 3, "left", "block-marquee");
  const outsideMove = [...original.slice(1), original[0]];
  await dragBlock(0, 6);
  await expectOrder(outsideMove);
  await selected.first().waitFor({ state: "hidden" });
  await runBlockAction(page, block(0), "復原");
  await expectOrder(original);

  await marquee(1, 1, "right");
  await block(2).click({ modifiers: ["Shift"] });
  await expectSelected(original.slice(1, 3), "Shift+click another block");
  await block(3).hover();
  await grip.click({ modifiers: ["Shift"] });
  await expectSelected(original.slice(1, 4), "Shift+click another block's grip");
  assert.equal(await actions(page).count(), 0);
  await capture(page, "block-shift-range");
  const groupMove = [original[0], ...original.slice(4), ...original.slice(1, 4)];
  await dragBlock(2, 6, "block-group-drag");
  await expectOrder(groupMove);
  await expectServerOrder(groupMove);
  await capture(page, "block-group-reordered");
  const observer = await openObject(browser, fixture);
  const reordered = body(observer).locator(":scope > [data-block-id]");
  await textIn(reordered.last(), content[3][1]);
  assert.deepEqual(await nodeIDs(reordered), groupMove);
  await observer.close();

  await page.keyboard.press("Control+z");
  await expectOrder(original);
  await expectServerOrder(original);
  await page.reload();
  await expectOrder(original);
  assert.deepEqual(await blocks.allTextContents(), content.map(([, value]) => value));
  await capture(page, "block-group-undo");
  await page.close();
}

const browser = await chromium.launch();
try {
  for (const [kind, title] of [
    ["document", "研究問題"],
    ["collection", "田野資料"],
    ["view", "工作進度"],
  ]) {
    const fixture = kind === "view"
      ? cli("view", "create", "--title", title, "--query", "{}", "--layout", "table", "--key", key())
      : cli("object", "create", "--title", title, "--kind", kind, "--key", key());
    const page = await openObject(browser, fixture);
    await status(page).waitFor({ state: "attached" });
    await body(page).click();
    await page.keyboard.insertText("物件正文會保留。");
    const paragraph = body(page).locator("p[data-block-id]");
    await textIn(paragraph, "物件正文會保留。").catch(async error => {
      throw new Error(`${kind} before reload: ${await body(page).innerHTML()}`, { cause: error });
    });
    const ids = await nodeIDs(paragraph);
    assert.equal(ids.length, 1);
    await status(page).waitFor({ state: "attached" });
    await page.reload();
    await textIn(paragraph, "物件正文會保留。").catch(async error => {
      throw new Error(`${kind} after reload: ${await body(page).innerHTML()}`, { cause: error });
    });
    assert.deepEqual(await nodeIDs(paragraph), ids);
    assert.equal(new URL(page.url()).searchParams.get("object"), fixture.id);
    if (kind === "collection") await page.getByRole("table", { name: "集合成員" }).waitFor();
    if (kind === "view") await page.getByRole("table", { name: "查詢結果" }).waitFor();
    await page.context().close();
  }

  await richBlocks(browser);

  const fixture = cli("object", "create", "--title", "訪談研究手冊", "--key", key());
  const page = await openObject(browser, fixture);
  await page.setViewportSize({ width: 1440, height: 980 });
  await status(page).waitFor({ state: "attached" });
  const editor = body(page);
  await editor.click();
  await openSlash(page);
  const anchorBefore = await page.evaluate(() => {
    const selection = getSelection();
    return [selection?.anchorNode?.textContent, selection?.anchorOffset];
  });
  await page.keyboard.press("Escape");
  await menu(page).waitFor({ state: "hidden" });
  assert.equal(await editor.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await page.evaluate(() => {
    const selection = getSelection();
    return [selection?.anchorNode?.textContent, selection?.anchorOffset];
  }), anchorBefore);
  await page.keyboard.insertText("訪談資料整理");
  await textIn(editor.locator("p"), "訪談資料整理");
  await editor.locator("p").last().evaluate(el => {
    const sel = getSelection();
    sel?.selectAllChildren(el);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: " ㄅ", selectionStart: 2, selectionEnd: 2 });
  await menu(page).waitFor({ state: "hidden" });
  await cdp.send("Input.insertText", { text: "以開放式問題理解參與者的經驗，保留原話與脈絡。" });
  await textIn(editor.locator("p"), "以開放式問題理解參與者的經驗，保留原話與脈絡。");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await openSlash(page);
  await option(page, "項目清單").hover();
  await menu(page).getByRole("option", { name: "項目清單", selected: true }).waitFor();
  const menuBox = await menu(page).boundingBox();
  const rowBox = await option(page, "項目清單").boundingBox();
  assert.equal(menuBox?.width, 324);
  assert.equal(rowBox?.height, 32);
  await capture(page, "slash-menu");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.insertText("heading");
  await option(page, "中標題").waitFor();
  assert.equal(await menu(page).getByRole("option").count(), 3);
  await capture(page, "slash-menu-narrow");
  const bounds = await menu(page).boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391, "Slash menu must fit a narrow screen");
  for (let i = 0; i < "heading".length; i++) await page.keyboard.press("Backspace");
  await page.setViewportSize({ width: 1440, height: 980 });
  await option(page, "項目清單").hover();
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(await menu(page).evaluate(el => {
    const computed = getComputedStyle(el);
    return computed.animationName === "none" || parseFloat(computed.animationDuration) <= 0.001;
  }));
  await page.keyboard.press("ArrowUp");
  await keyboardChoose(page, "項目清單");
  await page.keyboard.insertText("訪談前準備");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("確認錄音同意");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("在開頭說明用途");
  await page.keyboard.press("Tab");
  const listBlocks = editor.locator("ul[data-block-id], ul li[data-block-id]");
  const topLists = editor.locator(":scope > ul");
  await editor.locator("ul ul ul").getByText("在開頭說明用途", { exact: true }).waitFor();
  const original = await nodeIDs(listBlocks);
  const originalText = await topLists.first().innerText();
  assert.ok(original.length >= 3);
  assert.equal(new Set(original).size, original.length);
  const leaf = listBlocks.filter({ hasText: "在開頭說明用途" }).last();
  const leafId = await leaf.getAttribute("data-block-id");
  assert.ok(leafId);
  await runBlockAction(page, leaf, "上移區塊");
  assert.equal(await topLists.evaluate(el => el === el.parentElement?.firstElementChild), true);
  assert.deepEqual(await nodeIDs(listBlocks), original);
  await runBlockAction(page, leaf, "複製區塊");
  await editor.locator(":scope > p").click();
  await runBlockAction(page, editor.locator(":scope > p"), "貼上區塊");
  await topLists.nth(1).waitFor();
  const copied = await nodeIDs(listBlocks);
  assert.equal(copied.length, original.length * 2);
  assert.equal(new Set(copied).size, copied.length);
  assert.deepEqual(await topLists.allInnerTexts(), [originalText, originalText]);
  await runBlockAction(page, topLists.last(), "復原");
  await topLists.nth(1).waitFor({ state: "detached" });
  assert.deepEqual(await nodeIDs(listBlocks), original);
  await status(page).waitFor({ state: "attached" });
  await page.reload();
  await editor.locator("ul ul ul").getByText("在開頭說明用途", { exact: true }).waitFor();
  assert.deepEqual(await nodeIDs(listBlocks), original);
  assert.equal(cli<{ block: { id: string; text: string } }>("block", "get", "--id", fixture.id, "--block", leafId).block.text,
    "在開頭說明用途");
  await capture(page, "nested-blocks");

  await contextualBlocks(browser, false);
  await contextualBlocks(browser, true);
  await blockSelection(browser);
  console.log("PASS: editor types, block identity, slash interactions, IME, nesting, duplicate/undo, table structure, persistence, desktop/mobile controls and multi-block selection/reordering");
} finally {
  await browser.close();
}
