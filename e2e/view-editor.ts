import assert from "node:assert/strict";
import { chromium, type Locator } from "playwright";
import { cli, openObject, type TestObject } from "./client";

const key = () => crypto.randomUUID();
const tag = key().slice(0, 8);
const scoreLabel = "分數 " + tag;
const score = cli<{ id: string }>("property", "create", "--name", scoreLabel, "--type", "number", "--key", key());

function assign(object: TestObject, value: number) {
  return cli("object", "update", "--id", object.id, "--version", String(object.version),
    "--properties", JSON.stringify({ [score.id]: value }), "--key", key());
}

const samples = [1, 2, 3].map(value =>
  assign(cli("object", "create", "--title", "樣本 " + tag + "-" + value, "--key", key()), value),
);

async function verifyRows(result: Locator, objects: TestObject[]) {
  await result.locator('[data-object-id="' + objects[0].id + '"]').waitFor();
  const ids = await result.locator("[data-object-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-object-id")));
  assert.deepEqual(ids, objects.map(object => object.id));
}

const browser = await chromium.launch();
try {
  const page = await openObject(browser, samples[0]);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const destination = (name: string) => page.getByRole("navigation", { name: "工作空間導覽" }).getByRole("button", { name, exact: true });
  await destination("查詢與檢視").click();
  const editor = page.getByRole("region", { name: "查詢設定" });
  const editButton = (name: string) => editor.getByRole("button", { name, exact: true });

  await editor.getByLabel("物件種類").selectOption("document");
  await editButton("新增條件").click();
  await editButton("預覽查詢").click();
  await editor.getByRole("alert").filter({ hasText: "請選擇篩選欄位並填寫條件值" }).waitFor();
  await editor.getByLabel("篩選欄位").selectOption(score.id);
  await editor.getByLabel("運算子").selectOption("gte");
  await editor.getByLabel("條件值").fill("2");
  await editButton("新增條件").click();
  await editButton("移除條件").last().click();
  await editButton("新增排序").click();
  await editButton("預覽查詢").click();
  await editor.getByRole("alert").filter({ hasText: "請選擇排序欄位" }).waitFor();
  await editor.getByLabel("排序欄位").selectOption(score.id);
  await editor.getByLabel("順序").selectOption("desc");
  await editButton("新增排序").click();
  await editButton("移除排序").last().click();

  await editor.getByText("儲存檢視", { exact: true }).click();
  const title = "測試檢視 " + tag;
  assert(await editButton("建立檢視").isDisabled());
  await editor.getByLabel("檢視名稱").fill(title);
  await editor.getByLabel("版面").selectOption("table");
  await editor.getByRole("checkbox", { name: scoreLabel, exact: true }).check();
  await editButton("預覽查詢").click();
  const preview = editor.getByRole("table", { name: "預覽結果" });
  await verifyRows(preview, [samples[2], samples[1]]);
  assert(await preview.getByRole("columnheader", { name: scoreLabel, exact: true }).isVisible());
  assert.equal(await editor.getByRole("alert").count(), 0);

  await editButton("建立檢視").click();
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  const viewId = new URL(page.url()).searchParams.get("object");
  assert(viewId);
  const table = page.getByRole("table", { name: "查詢結果" });
  await verifyRows(table, [samples[2], samples[1]]);
  async function reopen() {
    await destination("依 ID 開啟").click();
    await page.getByLabel("Object ID", { exact: true }).fill(viewId!);
    await button("開啟").click();
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
  }
  await reopen();
  await verifyRows(table, [samples[2], samples[1]]);
  assert(await table.getByRole("columnheader", { name: scoreLabel, exact: true }).isVisible());
  await page.getByText("編輯查詢條件", { exact: true }).click();
  assert.equal(await editor.getByLabel("條件值").inputValue(), "2");
  assert.equal(await editor.getByLabel("順序").inputValue(), "desc");
  assert(await editor.getByRole("checkbox", { name: scoreLabel, exact: true }).isChecked());
  await editor.getByLabel("運算子").selectOption("lte");
  await editor.getByLabel("順序").selectOption("asc");
  await editor.getByLabel("版面").selectOption("list");
  await editButton("儲存檢視設定").click();
  const list = page.getByRole("list", { name: "查詢結果" });
  await verifyRows(list, [samples[0], samples[1]]);
  await reopen();
  await verifyRows(list, [samples[0], samples[1]]);
  assert((await list.locator("li").first().innerText()).includes(scoreLabel));

  assign(samples[2], 0);
  await button("重新執行").click();
  await verifyRows(list, [samples[2], samples[0], samples[1]]);
  console.log("Web query and view editor passed");
} finally {
  await browser.close();
}
