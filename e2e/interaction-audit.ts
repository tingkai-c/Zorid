import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Locator } from "playwright";
import { cli, openObject, runWorkspaceCommand } from "./client";

const fixture = cli("object", "create", "--title", "研究筆記", "--key", crypto.randomUUID());
cli("object", "create", "--title", "閱讀清單", "--key", crypto.randomUUID());
const browser = await chromium.launch();
try {
  const page = await openObject(browser, fixture);
  await page.setViewportSize({ width: 1280, height: 800 });
  const buttons = (name: string) => page.getByRole("button", { name, exact: true });
  const sidebar = page.getByRole("complementary", { name: "物件側欄", exact: true });
  const opener = buttons("工作空間指令");
  const destinations = ["所有物件", "新增物件", "新增集合", "依 ID 開啟", "欄位目錄", "查詢與檢視"];
  async function checkSidebar() {
    await sidebar.waitFor();
    assert.equal(await sidebar.getByRole("navigation", { name: "工作空間導覽" }).count(), 0);
    for (const name of destinations) {
      assert.equal(await sidebar.getByRole("button", { name, exact: true }).count(), 0, name);
      assert.equal(await sidebar.getByRole("link", { name, exact: true }).count(), 0, name);
    }
  }
  const menu = page.getByRole("dialog", { name: "工作空間指令" });
  const search = page.getByRole("combobox", { name: "搜尋指令" });
  const heading = (name: string) => page.getByRole("heading", { name, exact: true, level: 1 });
  const focused = (el: Locator) => el.evaluate(node => node === document.activeElement);
  async function capture(name: string) {
    const dir = process.env.KLAC_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
    if (dir) {
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, "klac-phase2-audit-" + name + ".png") });
    }
  }
  async function fits() {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "content extends beyond the viewport");
  }

  const title = page.getByLabel("標題", { exact: true });
  assert.equal(await title.evaluate(el => getComputedStyle(el).cursor), "text");
  await title.focus();
  await page.keyboard.press("End");
  await page.keyboard.type("/");
  assert.equal(await title.innerText(), fixture.title + "/");
  assert.equal(await menu.count(), 0);
  const initialEntries = await page.evaluate(() => history.length);
  fixture.title += " · 修訂";
  await title.fill(fixture.title);
  await title.press("Enter");
  await heading(fixture.title).waitFor();
  await page.getByText("已儲存。", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => history.length), initialEntries, "saving preserves navigation history");

  await checkSidebar();
  await buttons("收合物件側欄").focus();
  await page.keyboard.press("Tab");
  assert.ok(await focused(opener));
  assert.ok(await opener.evaluate(el => {
    const style = getComputedStyle(el);
    return el.matches(":focus-visible") && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
  }));
  await page.mouse.move(1, 1);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.ok(await opener.evaluate(el => getComputedStyle(el).transitionDuration.split(",").some(t => parseFloat(t) > 0)));
  const initial = await opener.evaluate(el => getComputedStyle(el).backgroundColor);
  await opener.hover();
  await page.waitForFunction(initial => {
    const button = document.querySelector('button[aria-label="工作空間指令"]');
    return button && getComputedStyle(button).backgroundColor !== initial;
  }, initial);
  assert.equal(await opener.evaluate(el => getComputedStyle(el).cursor), "pointer");
  await page.keyboard.press("/");
  await menu.waitFor();
  assert.ok(await menu.evaluate(el => {
    const style = getComputedStyle(el);
    return style.animationName !== "none" && parseFloat(style.animationDuration) > 0;
  }), "the command dialog animates when motion is enabled");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(await opener.evaluate(el => getComputedStyle(el).transitionDuration.split(",").every(t => {
    const ms = parseFloat(t) * (t.trim().endsWith("ms") ? 1 : 1000);
    return ms <= 1;
  })), "reduced motion should disable perceptible transitions");

  await page.keyboard.press("/");
  await menu.waitFor();
  assert.equal(await menu.evaluate(el => getComputedStyle(el).animationName), "none");
  assert.ok(await focused(search));
  await search.fill("zz-no-match");
  await menu.getByRole("status").waitFor();
  await search.fill("");
  await menu.getByRole("button", { name: "指令", exact: true }).click();
  await search.focus();
  await page.keyboard.press("ArrowDown");
  assert.match(await menu.getByRole("option", { selected: true }).innerText(), /新增物件/);
  await capture("commands");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.ok(await focused(opener), "Escape restores keyboard focus to the opener");
  await buttons("工作空間指令").click();
  await menu.getByRole("button", { name: "關閉" }).click();
  await menu.waitFor({ state: "hidden" });
  assert.ok(await focused(buttons("工作空間指令")));
  await buttons("工作空間指令").click();
  const bounds = await menu.boundingBox();
  assert.ok(bounds && bounds.x > 2 && bounds.y > 2);
  await page.mouse.click(bounds.x - 2, bounds.y - 2);
  await menu.waitFor({ state: "hidden" });
  assert.ok(await focused(buttons("工作空間指令")));
  await buttons("工作空間指令").click();
  await search.fill("欄位");
  await page.keyboard.press("Enter");
  await heading("欄位目錄").waitFor();

  for (const [name, section] of [
    ["新增物件", "create"],
    ["新增集合", "collection"],
    ["查詢與檢視", "query"],
    ["依 ID 開啟", "open"],
  ]) {
    await runWorkspaceCommand(page, name);
    await heading(name).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("section"), section);
  }
  const id = page.getByLabel("Object ID", { exact: true });
  await id.fill(crypto.randomUUID());
  await buttons("開啟").click();
  await page.getByRole("alert").waitFor();
  await id.fill(fixture.id);
  await buttons("開啟").click();
  await heading(fixture.title).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.getByText("物件屬性", { exact: true }).click();
  await page.getByText("物件資訊", { exact: true }).click();
  await page.getByText(fixture.id, { exact: true }).waitFor();

  await runWorkspaceCommand(page, "所有物件");
  const table = page.getByRole("table", { name: "物件列表" });
  await table.waitFor();
  await capture("desktop");
  await page.getByLabel("每頁筆數").fill("1");
  await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
  const first = table.getByRole("link").first();
  const href = await first.getAttribute("href");
  await buttons("下一頁").click();
  await page.waitForFunction(url => {
    const link = document.querySelector("tbody a");
    return link && link.getAttribute("href") !== url;
  }, href);
  await buttons("上一頁").click();
  await page.waitForFunction(url => document.querySelector("tbody a")?.getAttribute("href") === url, href);
  await buttons("重新執行").click();
  await first.waitFor();
  const resultTitle = await first.innerText();
  await first.click();
  await heading(resultTitle).waitFor();
  const resultUrl = page.url();
  assert.equal(new URL(resultUrl).searchParams.get("object"), new URL(href!, resultUrl).searchParams.get("object"));
  await runWorkspaceCommand(page, "欄位目錄");
  await heading("欄位目錄").waitFor();
  const fieldsUrl = page.url();
  assert.equal(new URL(fieldsUrl).searchParams.get("section"), "fields");
  await page.goBack();
  await heading(resultTitle).waitFor();
  assert.equal(page.url(), resultUrl);
  await page.goBack();
  await heading("所有物件").waitFor();
  await table.waitFor();
  const library = new URL(page.url());
  assert.equal(library.searchParams.has("section"), false);
  assert.equal(library.searchParams.has("object"), false);
  await page.goForward();
  await heading(resultTitle).waitFor();
  assert.equal(page.url(), resultUrl);
  await page.goForward();
  await heading("欄位目錄").waitFor();
  assert.equal(page.url(), fieldsUrl);
  await fits();

  await page.setViewportSize({ width: 375, height: 812 });
  await buttons("展開物件側欄").click();
  await checkSidebar();
  await capture("mobile-sidebar");
  const mobileToggle = page.getByRole("button", { name: /^(展開|收合)物件側欄$/ });
  await runWorkspaceCommand(page, "所有物件");
  await table.waitFor();
  await fits();
  await capture("mobile");
  await page.keyboard.press("Control+k");
  await menu.waitFor();
  await fits();
  await search.fill("新增集合");
  await menu.getByRole("option", { name: "新增集合" }).click();
  await heading("新增集合").waitFor();
  if (await mobileToggle.getAttribute("aria-expanded") === "false") await mobileToggle.click();
  await buttons("離開").click();
  await page.getByLabel("存取權杖").waitFor();
  assert.equal(await sidebar.count(), 0);
  console.log("PASS: keyboard focus, cursor, hover, reduced motion, command search and navigation, lookup recovery, pagination, narrow viewport and logout");
} finally {
  await browser.close();
}
