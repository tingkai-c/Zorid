import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { cli, openObject, openObjectInPage } from "./client";

type Block = { id: string; type: string; text: string };
type BlockResult = { id: string; sequence: number; block: Block };

const key = () => crypto.randomUUID();
const create = (title: string) => cli("object", "create", "--title", title, "--key", key());
const body = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const synced = (page: Page) => page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" });
const blocks = (page: Page) => body(page).locator("[data-block-id]");
const paragraph = (page: Page, index: number) => blocks(page).nth(index);

async function blockID(page: Page, index: number) {
  const id = await paragraph(page, index).getAttribute("data-block-id");
  assert.ok(id);
  return id;
}

async function matches(page: Page, expected: string[], scenario = "") {
  await page.waitForFunction((texts) => {
    const editor = document.querySelector('[contenteditable="true"][aria-label="正文"]');
    const actual = Array.from(editor?.querySelectorAll("[data-block-id]") ?? [], el => el.textContent);
    return JSON.stringify(actual) === JSON.stringify(texts);
  }, expected).catch(async error => {
    throw new Error(`${scenario ? scenario + ": " : ""}expected ${JSON.stringify(expected)} in ${await body(page).innerHTML()}`, { cause: error });
  });
}

async function caret(page: Page, index: number, offset: number) {
  await body(page).focus();
  await paragraph(page, index).evaluate((block, at) => {
    const node = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode();
    if (!node) throw new Error("The block has no caret target");
    getSelection()?.setBaseAndExtent(node, at, node, at);
  }, offset);
}

async function offlineReady(page: Page) {
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await navigatorOnline(page, true);
}

async function navigatorOnline(page: Page, online: boolean) {
  await page.waitForFunction(expected => navigator.onLine === expected, online);
}

async function reopenOffline(browser: Browser) {
  const fixture = create("離線重開 · 訪談備忘");
  const profile = await mkdtemp(join(tmpdir(), "zorid-offline-profile-"));
  let device: BrowserContext | undefined;
  try {
    device = await chromium.launchPersistentContext(profile);
    const page = await openObjectInPage(device.pages()[0] ?? await device.newPage(), fixture);
    const observer = await openObject(browser, fixture);
    await synced(page);
    await body(page).click();
    await page.keyboard.insertText("訪談備忘");
    await matches(observer, ["訪談備忘"]);
    await offlineReady(page);
    const id = await blockID(page, 0);
    await device.setOffline(true);
    await navigatorOnline(page, false);
    await caret(page, 0, 4);
    await page.keyboard.insertText("（離線續寫）");
    await matches(page, ["訪談備忘（離線續寫）"]);
    await page.locator('[data-body-sync="offline"][data-body-pending="true"]').waitFor({ state: "attached" });
    assert.equal(await paragraph(observer, 0).textContent(), "訪談備忘");
    await device.close();
    device = undefined;

    // A new browser process uses the same on-disk profile. Sign in with the same
    // credential because the workspace session belongs to the closed tab.
    device = await chromium.launchPersistentContext(profile, { offline: true });
    const reopened = await openObjectInPage(device.pages()[0] ?? await device.newPage(), fixture);
    await navigatorOnline(reopened, false);
    await matches(reopened, ["訪談備忘（離線續寫）"]);
    assert.equal(await blockID(reopened, 0), id);
    await device.setOffline(false);
    await matches(observer, ["訪談備忘（離線續寫）"]);
    await synced(reopened);
    await observer.context().close();
  } finally {
    await device?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

// A local reorder and a remote text edit must stay separate in the Yjs undo history.
async function undoGroupMove(browser: Browser) {
  const fixture = create("共同編輯 · 調整議程");
  const author = await openObject(browser, fixture);
  const observer = await openObject(browser, fixture);
  await Promise.all([synced(author), synced(observer)]);
  await body(author).click();
  await author.keyboard.insertText("議題");
  await author.keyboard.press("Enter");
  await author.keyboard.insertText("討論");
  await author.keyboard.press("Enter");
  await author.keyboard.insertText("結論");
  await matches(observer, ["議題", "討論", "結論"]);
  const ids = await blocks(observer).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-block-id")));

  await paragraph(author, 0).click();
  await author.keyboard.press("Escape");
  await paragraph(author, 1).click({ modifiers: ["Shift"] });
  await paragraph(author, 1).hover();
  await author.getByRole("button", { name: "區塊操作", exact: true }).press("ArrowDown");
  await matches(observer, ["結論", "議題", "討論"], "group move received by the second client");

  await caret(observer, 0, 2);
  await observer.keyboard.insertText("待確認");
  await caret(observer, 2, 2);
  await observer.keyboard.insertText("與共識");
  await matches(author, ["結論待確認", "議題", "討論與共識"]);
  await author.keyboard.press("Control+z");
  await Promise.all([author, observer].map(page => matches(page, ["議題", "討論與共識", "結論待確認"], "undo group move")));
  assert.deepEqual(await blocks(observer).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-block-id"))), ids);
  await caret(observer, 1, 5);
  await observer.keyboard.insertText("（確認）");
  await matches(author, ["議題", "討論與共識（確認）", "結論待確認"]);
  await author.keyboard.press("Control+Shift+z");
  await Promise.all([author, observer].map(page => matches(page, ["結論待確認", "議題", "討論與共識（確認）"], "redo group move")));
  assert.deepEqual(await blocks(observer).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-block-id"))), [ids[2], ids[0], ids[1]]);

  await paragraph(observer, 2).hover();
  await observer.getByRole("button", { name: "區塊操作", exact: true }).click();
  await observer.getByRole("dialog", { name: "區塊操作", exact: true })
    .getByRole("button", { name: "刪除區塊", exact: true }).click();
  await matches(author, ["結論待確認", "議題"], "remote deletion of moved block");
  await author.keyboard.press("Control+z");
  await Promise.all([author, observer].map(page => matches(page, ["議題", "結論待確認"], "undo group move after remote deletion")));
  assert.deepEqual(await blocks(observer).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-block-id"))), [ids[0], ids[2]]);
  await Promise.all([author.context().close(), observer.context().close()]);
}

const browser = await chromium.launch();
try {
  for (const reconnectFirst of ["left", "right"]) {
    const fixture = create(`離線合併 · ${reconnectFirst}`);
    const left = await openObject(browser, fixture);
    const right = await openObject(browser, fixture);
    await Promise.all([synced(left), synced(right)]);
    await body(left).click();
    await left.keyboard.insertText("ABCDE");
    await matches(right, ["ABCDE"]);
    await Promise.all([offlineReady(left), offlineReady(right)]);
    const id = await blockID(left, 0);
    assert.equal(await blockID(right, 0), id);

    await Promise.all([left.context().setOffline(true), right.context().setOffline(true)]);
    await Promise.all([navigatorOnline(left, false), navigatorOnline(right, false)]);
    await caret(left, 0, 1);
    await left.keyboard.insertText("左");
    await matches(left, ["A左BCDE"]);
    await caret(right, 0, 4);
    await right.keyboard.insertText("右");
    await matches(right, ["ABCD右E"]);
    await Promise.all([left, right].map(page =>
      page.locator('[data-body-sync="offline"][data-body-pending="true"]').waitFor({ state: "attached" }),
    ));

    // A full navigation proves the service worker and device cache can reopen the editor.
    if (reconnectFirst === "right") {
      await left.reload({ waitUntil: "domcontentloaded" });
      await matches(left, ["A左BCDE"]);
      assert.equal(await blockID(left, 0), id);
    }

    const [first, second] = reconnectFirst === "left" ? [left, right] : [right, left];
    const firstText = reconnectFirst === "left" ? "A左BCDE" : "ABCD右E";
    await first.context().setOffline(false);
    await navigatorOnline(first, true);
    await eventually(() => cli<BlockResult>("block", "get", "--id", fixture.id, "--block", id).block.text === firstText);
    assert.equal(await paragraph(second, 0).textContent(), reconnectFirst === "left" ? "ABCD右E" : "A左BCDE");
    await second.context().setOffline(false);
    await Promise.all([
      matches(left, ["A左BCD右E"], `${reconnectFirst} reconnected first, left client`),
      matches(right, ["A左BCD右E"], `${reconnectFirst} reconnected first, right client`),
    ]);
    await eventually(() => cli<BlockResult>("block", "get", "--id", fixture.id, "--block", id).block.text === "A左BCD右E");
    await Promise.all([left.context().close(), right.context().close()]);
  }

  await reopenOffline(browser);
  await undoGroupMove(browser);

  const fixture = create("共同編輯 · 研究筆記");
  const author = await openObject(browser, fixture);
  const observer = await openObject(browser, fixture);
  await Promise.all([synced(author), synced(observer)]);
  await body(author).click();
  await author.keyboard.insertText("研究方法");
  await author.keyboard.press("End");
  await author.keyboard.press("Enter");
  await author.keyboard.insertText("訪談提綱");
  await matches(observer, ["研究方法", "訪談提綱"]);
  const firstID = await blockID(author, 0);
  const secondID = await blockID(author, 1);
  await synced(author);
  const beforeAgent = cli<BlockResult>("block", "get", "--id", fixture.id, "--block", firstID).block;
  const cdp = await author.context().newCDPSession(author);
  await caret(author, 1, 4);
  await cdp.send("Input.imeSetComposition", { text: " ㄅ", selectionStart: 2, selectionEnd: 2 });
  const operation = ["block", "edit", "--id", fixture.id, "--block", firstID, "--operation", "insertAfter",
    "--text", "代理摘要：區分觀察與詮釋。", "--key", key()];
  const inserted = cli<BlockResult>(...operation);
  assert.equal(cli<BlockResult>(...operation).block.id, inserted.block.id);
  await matches(observer, ["研究方法", inserted.block.text, "訪談提綱"]);
  await cdp.send("Input.insertText", { text: "補充" });
  await matches(author, ["研究方法", inserted.block.text, "訪談提綱補充"]);
  await matches(observer, ["研究方法", inserted.block.text, "訪談提綱補充"]);
  assert.equal(await author.evaluate(() => getSelection()?.anchorNode?.parentElement?.closest("[data-block-id]")?.getAttribute("data-block-id")), secondID);
  await author.keyboard.press("Control+z");
  await matches(observer, ["研究方法", inserted.block.text, "訪談提綱"]);

  await caret(author, 0, 4);
  await author.keyboard.insertText("更新");
  await matches(observer, ["研究方法更新", inserted.block.text, "訪談提綱"]);
  const replace = (old: string) => cli<BlockResult>("block", "edit", "--id", fixture.id, "--block", firstID,
    "--operation", "replace", "--expected-text", old, "--text", "研究方法與發現", "--key", key());
  assert.throws(() => replace(beforeAgent.text), /block_conflict/);
  replace(cli<BlockResult>("block", "get", "--id", fixture.id, "--block", firstID).block.text);
  await matches(author, ["研究方法與發現", inserted.block.text, "訪談提綱"]);
  await matches(observer, ["研究方法與發現", inserted.block.text, "訪談提綱"]);
  const reopened = await openObject(browser, fixture);
  await matches(reopened, ["研究方法與發現", inserted.block.text, "訪談提綱"]);
  assert.deepEqual(await blocks(reopened).evaluateAll(elements => elements.map(el => el.getAttribute("data-block-id"))),
    [firstID, inserted.block.id, secondID]);
  console.log("PASS: live collaboration, both offline reconnect orders, offline reload and browser restart, agent edit during IME, scoped undo, and conditional block replacement");
} finally {
  await browser.close();
}

async function eventually(check: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("The CLI did not read the expected persisted block");
    await Bun.sleep(50);
  }
}
