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
  const queue = (page: Page) => page.getByRole("list", { name: "待同步的欄位" });

  async function openProperties(page: Page) {
    const properties = page.getByRole("region", { name: "物件屬性" });
    if (!(await properties.isVisible())) await page.getByText("物件屬性", { exact: true }).click();
    await fieldSelect(page).locator(`option[value="${leftField}"]`).waitFor({ state: "attached" });
  }

  async function offline(page: Page) {
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.context().setOffline(true);
  }

  async function edit(page: Page, fieldId: string, value: string) {
    await openProperties(page);
    await fieldSelect(page).selectOption(fieldId);
    await page.getByLabel("欄位值", { exact: true }).fill(value);
    await page.getByRole("button", { name: "儲存欄位值" }).click();
    await page.getByText(value, { exact: true }).waitFor();
  }

  async function reconnect(page: Page) {
    const response = page.waitForResponse((event) => event.request().method() === "PATCH" &&
      event.url().endsWith("/" + object.id) && event.ok());
    await page.context().setOffline(false);
    await response;
    await queue(page).waitFor({ state: "hidden" });
  }

  await Promise.all([openProperties(first), openProperties(second)]);
  await Promise.all([offline(first), offline(second)]);
  await edit(first, leftField, "第一端離線");
  await edit(second, rightField, "第二端離線");
  await first.reload({ waitUntil: "domcontentloaded" });
  await first.getByRole("heading", { name: object.title, exact: true }).waitFor();
  await openProperties(first);
  await queue(first).getByRole("button", { name: "離線欄位甲 · 待同步" }).click();
  await first.getByText("第一端離線", { exact: true }).waitFor();
  await reconnect(second);
  await reconnect(first);
  assert.deepEqual(server().properties, {
    [leftField]: "第一端離線",
    [rightField]: "第二端離線",
  });

  for (const page of [first, second]) {
    await page.reload({ waitUntil: "domcontentloaded" });
    await openProperties(page);
    await offline(page);
  }
  await edit(first, leftField, "第一端新內容");
  await edit(second, leftField, "第二端新內容");
  await reconnect(first);
  await second.context().setOffline(false);
  await second.getByRole("alert").getByText("此欄位已在其他裝置修改。").waitFor();
  await second.getByText("本機值", { exact: true }).waitFor();
  await second.getByText("伺服器值", { exact: true }).waitFor();
  assert.equal(server().properties?.[leftField], "第一端新內容");
  await second.getByRole("button", { name: "保留本機值並同步" }).click();
  await queue(second).waitFor({ state: "hidden" });
  assert.deepEqual(server().properties, {
    [leftField]: "第二端新內容",
    [rightField]: "第二端離線",
  });

  console.log("PASS: independent offline property edits, reload, same-field conflict, and explicit retry");
} finally {
  await browser.close();
}
