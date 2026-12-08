import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { cli, openObject, runWorkspaceCommand, type TestObject } from "./client";

const key = () => crypto.randomUUID();
const prefix = `驗收-${key().slice(0, 8)}`;
const makeObject = (title: string, kind = "document") =>
  cli("object", "create", "--title", prefix + title, "--kind", kind, "--key", key());
const field = (name: string, type: string, multiple = false) =>
  cli<{ id: string }>("property", "create", "--name", prefix + name, "--type", type,
    ...(multiple ? ["--multiple"] : []), "--key", key());
const read = (id: string) =>
  cli<TestObject & { collections: string[]; columns: string[] }>("object", "get", "--id", id);
const properties = (page: Page) => page.getByRole("region", { name: "物件屬性", exact: true });

async function capture(page: Page, name: string) {
  const dir = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `zorid-properties-${name}.png`), animations: "disabled" });
}

async function patch(page: Page, id: string, act: () => Promise<unknown>) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith("/" + id)),
    act(),
  ]);
  assert.equal(response.status(), 200, JSON.stringify({payload: response.request().postData(), error: await response.text()}));
}

async function pick(page: Page, label: string, id: string) {
  const select = page.getByRole("combobox", { name: new RegExp("^" + label) });
  const group = select.locator("xpath=ancestor::div[contains(@class,'picker')][1]");
  if (await select.locator(`option[value="${id}"]`).count() === 0) {
    // Wait for the picker request to finish; larger workspaces paginate results.
    await select.locator("option").nth(1).waitFor({ state: "attached" });
  }
  while (await select.locator(`option[value="${id}"]`).count() === 0) {
    const next = group.getByRole("button", { name: "下一批選項" });
    assert.ok(await next.isEnabled(), `Object ${id} missing from picker`);
    const previous = await select.locator("option").nth(1).getAttribute("value");
    await next.click();
    await select.locator(`option[value="${previous}"]`).waitFor({ state: "detached" });
  }
  await select.selectOption(id);
}

const browser = await chromium.launch();
try {
  const lin = makeObject("小林");
  const peer = makeObject("小美");
  const group = makeObject("同學", "collection");
  const team = makeObject("夥伴", "collection");
  const text = field("班級", "text");
  const one = field("負責人", "reference");
  const many = field("夥伴", "reference", true);
  const personPage = await openObject(browser, lin);
  await properties(personPage).waitFor();
  assert.ok(await properties(personPage).evaluate(element => {
    const editor = document.querySelector('[aria-label="正文"]');
    return editor && Boolean(element.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING);
  }));
  const selectField = async (id: string) => {
    await properties(personPage).getByRole("button", { name: "新增屬性", exact: true }).click();
    await personPage.getByRole("combobox", { name: /^物件欄位/ }).selectOption(id);
  };
  const saveValue = () => patch(personPage, lin.id, () =>
    personPage.getByRole("button", { name: "儲存欄位值", exact: true }).click());
  await selectField(text.id);
  await personPage.getByLabel("欄位值", { exact: true }).fill("資工二甲");
  await saveValue();
  assert.equal(read(lin.id).properties?.[text.id], "資工二甲");
  await selectField(one.id);
  await pick(personPage, "欄位值", peer.id);
  await saveValue();
  assert.equal(read(lin.id).properties?.[one.id], peer.id);
  await selectField(many.id);
  await pick(personPage, "欄位值", peer.id);
  await pick(personPage, "欄位值", lin.id);
  await saveValue();
  assert.deepEqual(read(lin.id).properties?.[many.id], [peer.id, lin.id]);
  await patch(personPage, lin.id, () => personPage.getByRole("button", { name: "清除值" }).click());
  assert.equal(read(lin.id).properties?.[many.id], undefined);
  await properties(personPage).getByRole("button", { name: `編輯 ${prefix}夥伴`, exact: true, expanded: true }).click();
  await properties(personPage).getByText("資工二甲", { exact: true }).waitFor();
  await capture(personPage, "desktop");

  await runWorkspaceCommand(personPage, "欄位目錄");
  await personPage.getByRole("combobox", { name: /^既有欄位/ }).selectOption(text.id);
  const renamed = prefix + "目前班級";
  await personPage.getByLabel("新名稱", { exact: true }).fill(renamed);
  await patch(personPage, text.id, () => personPage.getByRole("button", { name: "重新命名", exact: true }).click());
  const catalog = cli<{ items: { id: string; name: string }[] }>("property", "list");
  assert.equal(catalog.items.find(x => x.id === text.id)?.name, renamed);

  const classPage = await openObject(browser, group);
  const teamPage = await openObject(browser, team);
  const addLin = async (page: Page) => {
    await pick(page, "加入物件", lin.id);
    await patch(page, lin.id, () => page.getByRole("button", { name: "加入集合" }).click());
    await page.getByRole("table", { name: "集合成員" }).getByRole("link", { name: lin.title }).waitFor();
  };
  await addLin(classPage);
  await addLin(teamPage);
  assert.deepEqual(read(lin.id).collections.sort(), [group.id, team.id].sort());

  await classPage.getByText("顯示欄位與順序", { exact: true }).click();
  const addColumn = (id: string) => patch(classPage, group.id, () =>
    classPage.getByRole("combobox", { name: /^加入顯示欄位/ }).selectOption(id));
  await addColumn(text.id);
  await addColumn(one.id);
  const table = classPage.getByRole("table", { name: "集合成員" });
  await table.getByRole("cell", { name: "資工二甲", exact: true }).waitFor();
  await table.getByRole("cell", { name: peer.title }).waitFor();
  const oneColumn = classPage.locator("li").filter({ hasText: prefix + "負責人" });
  await patch(classPage, group.id, () => oneColumn.getByRole("button", { name: "上移" }).click());
  assert.deepEqual(read(group.id).columns, [one.id, text.id]);
  const headers = table.getByRole("columnheader");
  await table.getByRole("columnheader", { name: renamed }).waitFor();
  assert.deepEqual(await headers.allTextContents(), ["標題", prefix + "負責人", renamed, "成員操作"]);
  await patch(classPage, group.id, () => oneColumn.getByRole("button", { name: "隱藏" }).click());
  assert.deepEqual(read(group.id).columns, [text.id]);
  await table.getByRole("columnheader", { name: prefix + "負責人" }).waitFor({ state: "hidden" });

  // The partner tab changed this member after the class tab last fetched it.
  await classPage.getByRole("button", { name: "重新執行", exact: true }).click();
  await table.getByRole("link", { name: lin.title }).waitFor();
  await patch(classPage, lin.id, () => table.getByRole("button", { name: "移除 " + lin.title }).click());
  await table.getByRole("link", { name: lin.title }).waitFor({ state: "hidden" });
  const persisted = read(lin.id);
  assert.deepEqual(persisted.collections, [team.id]);
  assert.equal(persisted.properties?.[text.id], "資工二甲");
  assert.equal(persisted.properties?.[one.id], peer.id);
  await addLin(classPage);
  await table.getByRole("cell", { name: "資工二甲", exact: true }).waitFor();
  const mobile = await openObject(browser, lin, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mobileProperties = properties(mobile);
  await mobileProperties.getByRole("button", { name: `編輯 ${renamed}`, exact: true }).tap();
  await mobileProperties.getByLabel("欄位值", { exact: true }).fill("資工三甲");
  await capture(mobile, "mobile-editing");
  await patch(mobile, lin.id, () => mobileProperties.getByRole("button", { name: "儲存欄位值", exact: true }).tap());
  await mobileProperties.getByText("資工三甲", { exact: true }).waitFor();
  assert.equal(read(lin.id).properties?.[text.id], "資工三甲");
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(mobile, "mobile");
  console.log("PASS: Web field rename / values / reference pickers / membership / column layout verified against CLI");
} finally {
  await browser.close();
}
