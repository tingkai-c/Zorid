import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { cli, openObject, openObjectInPage, workspace } from "./client";
import { pdf } from "./file-fixtures";

const browser = await chromium.launch();
const body = (page: Page) => page.getByRole("textbox", { name: "正文", exact: true });
const panel = (page: Page) => page.getByRole("complementary", { name: "留言", exact: true });
const quote = "逐一確認館藏";
const content = `第一步：${quote}，再整理展覽資料。`;

async function select(page: Page, text: string, backwards = false) {
  await body(page).focus();
  await body(page).locator("[data-block-id]").first().evaluate((block, [selection, backward]) => {
    const node = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode();
    if (!node?.textContent) throw new Error("missing editor text");
    const start = node.textContent.indexOf(selection);
    if (start === -1) throw new Error("missing selection text");
    const end = start + selection.length;
    getSelection()?.setBaseAndExtent(node, backward ? end : start, node, backward ? start : end);
  }, [text, backwards] as const);
}

async function waitForHighlight(page: Page, text: string, scenario: string) {
  await page.waitForFunction(expected => ["zorid-annotation", "zorid-active-annotation"].some(name =>
    [...(CSS.highlights.get(name) ?? [])].some(range => range.toString() === expected)), text).catch(async error => {
    const highlights = await page.evaluate(() => [...CSS.highlights.values()].flatMap(entry =>
      [...entry].map(range => range.toString())));
    throw new Error(`${scenario}: expected ${text}, received ${JSON.stringify(highlights)} in ${await body(page).innerHTML()}`,
      { cause: error });
  });
}

try {
  const object = cli("object", "create", "--title", "博物館田野筆記", "--key", crypto.randomUUID());
  const author = await openObject(browser, object, { viewport: { width: 1440, height: 960 } });
  const reader = await openObject(browser, object, {
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    isMobile: true,
    hasTouch: true,
  });
  await Promise.all([author, reader].map(page => page.locator('[data-body-sync="synced"]').waitFor({ state: "attached" })));
  await body(author).click();
  await author.keyboard.insertText(content);
  await body(reader).getByText(content).waitFor();

  await author.getByRole("button", { name: "頁面留言" }).click();
  await panel(author).getByText("尚無留言").waitFor();
  await panel(author).getByRole("textbox", { name: "頁面留言" }).fill("本頁可附上展覽的資料來源。");
  await panel(author).getByRole("button", { name: "送出留言" }).click();
  await panel(author).getByText("本頁可附上展覽的資料來源。").waitFor();
  await author.waitForFunction(() => document.activeElement?.hasAttribute("data-comment-thread"));
  await author.keyboard.press("Escape");
  await panel(author).waitFor({ state: "hidden" });
  await author.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "頁面留言");

  await select(author, quote, true);
  await author.getByRole("button", { name: "選字留言" }).click();
  const annotation = panel(author).getByRole("textbox", { name: "選取文字留言" });
  await annotation.fill("這裡指陶器和手稿。");
  await panel(author).getByRole("button", { name: "送出留言" }).click();
  await panel(author).getByText("這裡指陶器和手稿。").waitFor();
  await waitForHighlight(author, quote, "after posting");

  await reader.getByRole("button", { name: "頁面留言" }).tap();
  await panel(reader).getByText("本頁可附上展覽的資料來源。").waitFor();
  await panel(reader).getByText("這裡指陶器和手稿。").waitFor();
  const thread = panel(reader).locator(".page-comment-thread").filter({ hasText: quote });
  await thread.getByRole("button", { name: "回覆", exact: true }).tap();
  await thread.getByRole("textbox", { name: "回覆留言" }).fill("收到，我會核對清單。");
  await thread.getByRole("button", { name: "送出回覆" }).tap();
  await panel(author).getByText("收到，我會核對清單。").waitFor({ timeout: 20_000 });

  await body(reader).focus();
  await reader.keyboard.press("Home");
  await reader.keyboard.insertText("準備：");
  await body(author).getByText("準備：" + content).waitFor();
  await waitForHighlight(author, quote, "after concurrent insertion");

  await author.reload();
  await author.getByRole("button", { name: "頁面留言" }).click();
  await panel(author).getByText("收到，我會核對清單。").waitFor();
  await waitForHighlight(author, quote, "after reload");
  await panel(author).getByRole("button", { name: quote, exact: true }).click();
  await waitForHighlight(author, quote, "after quote navigation");

  const screenshots = process.env.ZORID_SCREENSHOT_DIR;
  if (screenshots) {
    for (const [page, viewport] of [[author, "desktop"], [reader, "narrow"]] as const) {
      await panel(page).getByRole("heading", { name: "留言", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${screenshots}/page-comments-${viewport}.png`, fullPage: true });
    }
  }

  await select(author, "展覽資料");
  await author.keyboard.press("Control+Shift+M");
  await panel(author).getByRole("textbox", { name: "選取文字留言" }).waitFor();
  await panel(author).getByRole("button", { name: "移除引文" }).click();

  await select(reader, "展覽資料");
  await reader.getByRole("button", { name: "選字留言" }).tap();
  await panel(reader).getByRole("textbox", { name: "選取文字留言" }).waitFor();
  await panel(reader).getByRole("button", { name: "移除引文" }).tap();

  await select(reader, quote);
  await reader.keyboard.press("Backspace");
  await panel(author).getByText("找不到原文").waitFor();
  assert.equal(await panel(author).getByText("這裡指陶器和手稿。").isVisible(), true);
  const file = cli("object", "create", "--title", "展品清單.pdf", "--kind", "file", "--key", crypto.randomUUID());
  const pdfPage = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const version = crypto.randomUUID();
  const bytes = pdf("Museum collection");
  await pdfPage.route(`**/v1/workspaces/${workspace}/files/${file.id}`, route => route.fulfill({
    json: { ...file, currentVersion: { id: version, contentType: "application/pdf", filename: file.title } },
  }));
  await pdfPage.route(`**/v1/workspaces/${workspace}/files/${file.id}/versions/${version}/content`, route =>
    route.fulfill({ contentType: "application/pdf", body: bytes }));
  await openObjectInPage(pdfPage, file);
  const preview = pdfPage.locator("iframe.file-pdf, img.file-pdf-page");
  await preview.waitFor();
  const before = await preview.boundingBox();
  assert.ok(before && before.height > 700);
  await pdfPage.getByRole("button", { name: "頁面留言" }).click();
  await panel(pdfPage).getByRole("textbox", { name: "頁面留言" }).fill("檔案已核對。");
  await panel(pdfPage).getByRole("button", { name: "送出留言" }).click();
  await panel(pdfPage).getByText("檔案已核對。").waitFor();
  assert.deepEqual(await preview.boundingBox(), before);
  if (screenshots) await pdfPage.screenshot({ path: `${screenshots}/page-comments-file.png` });
} finally {
  await browser.close();
}
