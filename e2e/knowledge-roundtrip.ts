import assert from "node:assert/strict";
import { chromium } from "playwright";
import { cli, openObject, type TestObject } from "./client";

type Field = { id: string; version: number };
interface Results { items: TestObject[]; nextOffset: number | null }
const key = () => crypto.randomUUID();

function field(name: string, valueType: string) {
  return cli<Field>("property", "create", "--name", name, "--type", valueType, "--key", key());
}

function object(title: string, kind = "document") {
  return cli("object", "create", "--title", title, "--kind", kind, "--key", key());
}

function update(item: TestObject, ...options: string[]) {
  return cli("object", "update", "--id", item.id, "--version", String(item.version), ...options, "--key", key());
}

const browser = await chromium.launch();
try {
  const otherClass = field("班級", "text");
  let lin = object("小林");
  const person = await openObject(browser, lin);
  await person.getByRole("region", { name: "物件屬性" }).getByRole("button", { name: "新增屬性", exact: true }).click();
  await person.getByText("建立新欄位", { exact: true }).click();
  await person.getByLabel("欄位名稱", { exact: true }).fill("班級");
  const [defined] = await Promise.all([
    person.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/properties")),
    person.getByRole("button", { name: "建立欄位", exact: true }).click(),
  ]);
  assert.ok(defined.ok(), `Web property creation returned ${defined.status()}`);
  const classField: Field = await defined.json();
  assert.notEqual(classField.id, otherClass.id);
  const classEditor = person.getByRole("button", { name: "編輯 班級", exact: true, expanded: true });
  await classEditor.waitFor();
  await person.getByLabel("欄位值", { exact: true }).fill("資工二甲");
  const [saved] = await Promise.all([
    person.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith("/objects/" + lin.id)),
    person.getByRole("button", { name: "儲存欄位值", exact: true }).click(),
  ]);
  assert.ok(saved.ok(), `Web property write returned ${saved.status()}`);
  lin = cli("object", "get", "--id", lin.id);
  assert.equal(lin.properties?.[classField.id], "資工二甲");
  assert.equal(lin.properties?.[otherClass.id], undefined);

  const classmates = update(object("同學", "collection"), "--columns", JSON.stringify([classField.id]));
  const partners = object("專案夥伴", "collection");
  lin = update(lin, "--collections", JSON.stringify([classmates.id, partners.id]));
  const classPage = await openObject(browser, classmates);
  const classTable = classPage.getByRole("table", { name: "集合成員" });
  const linRow = classTable.getByRole("row").filter({ hasText: lin.title });
  await linRow.getByText("資工二甲", { exact: true }).waitFor();
  const partnersPage = await openObject(browser, partners);
  await partnersPage.getByRole("table", { name: "集合成員" }).getByText(lin.title, { exact: true }).waitFor();

  const tasks = object("任務", "collection");
  const assignee = field("負責人", "reference");
  const status = field("狀態", "text");
  const otherPerson = object("小美");
  const task = (title: string, owner: TestObject, state: string) => update(
    object(title), "--collections", JSON.stringify([tasks.id]),
    "--properties", JSON.stringify({ [assignee.id]: owner.id, [status.id]: state }),
  );
  const matching = [
    task("準備大綱", lin, "進行中"),
    task("撰寫報告", lin, "進行中"),
    task("交付圖表", lin, "進行中"),
  ];
  task("別人的工作", otherPerson, "進行中");
  task("已交作業", lin, "已完成");
  const query = {
    collectionId: tasks.id,
    filters: [
      { propertyId: assignee.id, op: "eq", value: lin.id },
      { propertyId: status.id, op: "eq", value: "進行中" },
    ],
    sort: [{ propertyId: status.id, direction: "asc" }],
  };
  const definition = JSON.stringify(query);
  const view = cli("view", "create", "--title", "小林進行中的任務", "--query", definition,
    "--layout", "table", "--columns", JSON.stringify([status.id]), "--key", key());
  const ids: string[] = [];
  let offset: number | null = 0;
  do {
    const page = cli<Results>("query", "run", "--json", definition, "--limit", "1", "--offset", String(offset));
    assert.equal(page.items.length, 1);
    ids.push(page.items[0].id);
    assert.ok(ids.length <= matching.length, "Pagination repeated an item");
    offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(ids.slice().sort(), matching.map(item => item.id).sort());

  cli("property", "rename", "--id", status.id, "--version", String(status.version), "--name", "進度", "--key", key());
  const fetched = cli<TestObject & { query: typeof query }>("view", "get", "--id", view.id);
  assert.deepEqual(fetched.query.filters, query.filters);
  assert.deepEqual(cli<Results>("view", "run", "--id", view.id).items.map(item => item.id), ids);
  const viewPage = await openObject(browser, view);
  const table = viewPage.getByRole("table", { name: "查詢結果" });
  await table.getByRole("columnheader", { name: "進度" }).waitFor();
  await table.getByRole("link", { name: matching[0].title }).waitFor();
  const screenshot = process.env.ZORID_SCREENSHOT;
  if (screenshot) {
    await table.scrollIntoViewIfNeeded();
    await viewPage.screenshot({ path: screenshot });
  }
  await viewPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await viewPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "The saved View overflows the mobile viewport");
  await viewPage.getByRole("button", { name: "展開物件側欄", exact: true }).click();
  await viewPage.getByRole("button", { name: "工作空間指令", exact: true }).click();
  const palette = viewPage.getByRole("dialog", { name: "工作空間指令" });
  await palette.getByRole("button", { name: "指令", exact: true }).click();
  const destinations = ["所有物件", "新增物件", "檔案庫", "索引狀態", "依 ID 開啟", "欄位目錄", "新增集合", "查詢與檢視"];
  const commands = palette.getByRole("option");
  assert.deepEqual((await commands.allTextContents()).sort(), destinations.sort());
  for (const name of destinations) {
    const command = palette.getByRole("option", { name, exact: true });
    await command.scrollIntoViewIfNeeded();
    assert.ok(await command.evaluate(option => {
      const rect = option.getBoundingClientRect();
      const scroll = option.closest(".command-scroll")?.getBoundingClientRect();
      return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth &&
        rect.top >= (scroll?.top ?? 0) - 1 && rect.bottom <= Math.min(scroll?.bottom ?? innerHeight, innerHeight) + 1;
    }), `Mobile palette clips ${name}`);
  }
  await palette.getByRole("button", { name: "關閉", exact: true }).click();
  await palette.waitFor({ state: "hidden" });
  await viewPage.getByRole("button", { name: "收合物件側欄", exact: true }).click();
  if (process.env.ZORID_MOBILE_SCREENSHOT) {
    await viewPage.screenshot({ path: process.env.ZORID_MOBILE_SCREENSHOT });
  }
  const pageSize = viewPage.getByLabel("每頁筆數");
  await pageSize.fill("1");
  await pageSize.blur();
  for (const [i, expectedId] of ids.entries()) {
    const row = table.locator(`tbody tr[data-object-id="${expectedId}"]`);
    await table.locator("tbody tr[data-object-id]:only-child").waitFor();
    await row.waitFor();
    assert.equal(await table.locator("tbody tr[data-object-id]").count(), 1);
    if (i < ids.length - 1) await viewPage.getByRole("button", { name: "下一頁", exact: true }).click();
  }
  await pageSize.fill("25");
  await pageSize.blur();
  await table.getByText(matching[0].title, { exact: true }).waitFor();
  update(matching[0], "--properties", JSON.stringify({ [status.id]: "已完成" }));
  await viewPage.getByRole("button", { name: "重新執行", exact: true }).click();
  await table.getByText(matching[0].title, { exact: true }).waitFor({ state: "hidden" });
  await table.getByText(matching[1].title, { exact: true }).waitFor();
  assert.equal(await table.locator("tbody tr[data-object-id]").count(), 2);
  assert.equal(cli<Results>("view", "run", "--id", view.id).items.length, 2);
  const taskLink = table.getByRole("link", { name: matching[1].title, exact: true });
  await taskLink.focus();
  await taskLink.press("Enter");
  await viewPage.getByRole("heading", { name: matching[1].title, exact: true }).waitFor();
  assert.equal(new URL(viewPage.url()).searchParams.get("object"), matching[1].id);
  console.log(`PASS: Web property → CLI; collection columns, reference filters, pagination and saved View · view=${view.id}`);
} finally {
  await browser.close();
}
