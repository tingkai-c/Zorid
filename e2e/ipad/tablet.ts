import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { devices, webkit } from "playwright";
import { cli, openObject } from "../client";

declare global {
  interface Window {
    zoridIPad: {
      prepare(): Promise<string>;
      agentArrived(): Promise<boolean>;
    };
  }
}

const key = () => crypto.randomUUID();
const fixture = cli("object", "create", "--title", "WebKit 平板共編驗收", "--key", key());
const browser = await webkit.launch();
try {
  const page = await openObject(browser, fixture, devices["iPad (gen 7)"]);
  await page.addScriptTag({ path: fileURLToPath(new URL("./scenario.js", import.meta.url)) });
  const first = await page.evaluate(() => window.zoridIPad.prepare());
  const list = () => cli<{ items: { id: string; type: string; text: string; depth: number }[] }>(
    "block", "list", "--object", fixture.id,
  ).items;
  const deadline = Date.now() + 10_000;
  for (;;) {
    const items = list();
    if (items.length === 2 && items[0].text === "研究方法" && items[1].text === "訪談提綱") {
      assert.deepEqual(items[0], { id: first, type: "paragraph", text: "研究方法", depth: 0 });
      break;
    }
    assert.ok(Date.now() < deadline, "The WebKit fixture did not sync");
    await Bun.sleep(50);
  }

  const inserted = cli<{ block: { id: string } }>("block", "edit", "--id", fixture.id, "--block", first,
    "--operation", "insertAfter", "--text", "代理摘要", "--key", key());
  await page.evaluate(() => window.zoridIPad.agentArrived());
  await page.keyboard.insertText("補充");
  await page.getByText("訪談提綱補充", { exact: true }).waitFor();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("dialog", { name: "區塊操作", exact: true }).getByRole("button", { name: "復原", exact: true }).click();
  await page.getByText("訪談提綱", { exact: true }).waitFor();
  assert.equal(await page.locator(`[data-block-id="${inserted.block.id}"]`).textContent(), "代理摘要");
  console.log("PASS: iPad-profile WebKit received a CLI insertion, preserved the caret and kept the insertion after local undo");
} finally {
  await browser.close();
}
