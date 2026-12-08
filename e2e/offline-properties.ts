import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { cli, openObject } from "./client";

const key = () => crypto.randomUUID();
const object = cli("object", "create", "--title", "離線欄位合併", "--key", key());
const makeField = (name: string) =>
  cli<{ id: string }>("property", "create", "--name", name, "--type", "text", "--key", key()).id;
const leftField = makeField("離線欄位甲");
const rightField = makeField("離線欄位乙");
const server = () => cli("object", "get", "--id", object.id);

const browser = await chromium.launch();
try {
  const first = await openObject(browser, object);
  const second = await openObject(browser, object);

  const fieldSelect = (page: Page) => page.getByRole("combobox", { name: "物件欄位" });
  const properties = (page: Page) => page.getByRole("region", { name: "物件屬性", exact: true });
  const editButton = (page: Page, name: string) =>
    properties(page).getByRole("button", { name: `編輯 ${name}`, exact: true });

  async function showFieldPicker(page: Page) {
    if (!await fieldSelect(page).isVisible()) {
      await properties(page).getByRole("button", { name: "新增屬性", exact: true }).click();
    }
    await fieldSelect(page).locator(`option[value="${leftField}"]`).waitFor({ state: "attached" });
  }

  async function offline(page: Page) {
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.context().setOffline(true);
  }

  async function save(page: Page, value: string) {
    await page.getByLabel("欄位值", { exact: true }).fill(value);
    await page.getByRole("button", { name: "儲存欄位值" }).click();
    await properties(page).getByText("待同步", { exact: true }).waitFor();
    await properties(page).getByRole("status").getByText(value, { exact: true }).waitFor();
  }

  async function reconnect(page: Page) {
    const response = page.waitForResponse((event) => event.request().method() === "PATCH" &&
      event.url().endsWith("/" + object.id) && event.ok());
    await page.context().setOffline(false);
    await response;
    await properties(page).getByText("待同步", { exact: true }).waitFor({ state: "hidden" });
  }

  await Promise.all([showFieldPicker(first), showFieldPicker(second)]);
  await Promise.all([offline(first), offline(second)]);
  await fieldSelect(first).selectOption(leftField);
  await save(first, "第一端離線");
  await fieldSelect(second).selectOption(rightField);
  await save(second, "第二端離線");
  await first.reload({ waitUntil: "domcontentloaded" });
  await first.getByRole("heading", { name: object.title, exact: true }).waitFor();
  await properties(first).getByText("待同步", { exact: true }).waitFor();
  await editButton(first, "離線欄位甲").click();
  await properties(first).getByRole("status").getByText("第一端離線", { exact: true }).waitFor();
  await reconnect(second);
  await reconnect(first);
  assert.deepEqual(server().properties, {
    [leftField]: "第一端離線",
    [rightField]: "第二端離線",
  });

  for (const page of [first, second]) {
    await page.reload({ waitUntil: "domcontentloaded" });
    await editButton(page, "離線欄位甲").click();
    await offline(page);
  }
  await save(first, "第一端新內容");
  await save(second, "第二端新內容");
  await reconnect(first);
  await second.context().setOffline(false);
  await second.getByRole("alert").getByText("此欄位已在其他裝置修改。").waitFor();
  await properties(second).getByText("有衝突", { exact: true }).waitFor();
  await second.getByText("本機值", { exact: true }).waitFor();
  await second.getByText("伺服器值", { exact: true }).waitFor();
  assert.equal(server().properties?.[leftField], "第一端新內容");
  await second.getByRole("button", { name: "保留本機值並同步" }).click();
  await properties(second).getByText("有衝突", { exact: true }).waitFor({ state: "hidden" });
  await properties(second).getByText("待同步", { exact: true }).waitFor({ state: "hidden" });
  assert.deepEqual(server().properties, {
    [leftField]: "第二端新內容",
    [rightField]: "第二端離線",
  });

  console.log("PASS: independent offline property edits, reload, same-field conflict, and explicit retry");
} finally {
  await browser.close();
}
