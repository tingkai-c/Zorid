import assert from "node:assert/strict";
import { chromium } from "playwright";

import { cli, openObject, workspace } from "./client";

const browser = await chromium.launch();
try {
  const runId = crypto.randomUUID();
  const created = cli("object", "create", "--title", "小林", "--key", runId);
  assert.equal(created.workspaceId, workspace);
  assert.ok(created.id);
  assert.equal(cli("object", "create", "--title", "小林", "--key", runId).id, created.id);

  const page = await openObject(browser, created);

  const webTitle = "小林 · Web 存檔";
  await page.getByLabel("標題").fill(webTitle);
  await page.getByRole("button", { name: "儲存標題" }).click();
  await page.getByText("已儲存。", { exact: true }).waitFor();
  const observed = cli("object", "get", "--id", created.id);
  assert.equal(observed.id, created.id);
  assert.equal(observed.title, webTitle);
  assert.equal(observed.version, created.version + 1);

  const agentTitle = "小林 · CLI 存檔";
  const updated = cli("object", "update", "--id", created.id, "--title", agentTitle,
    "--version", String(observed.version), "--key", crypto.randomUUID());
  assert.equal(updated.version, observed.version + 1);
  await page.getByRole("button", { name: "載入最新版本" }).click();
  await page.getByRole("heading", { name: agentTitle, exact: true }).waitFor();
  assert.equal(await page.getByLabel("標題").inputValue(), agentTitle);
  assert.equal(new URL(page.url()).searchParams.get("object"), created.id);
  console.log(`PASS: agent CLI → Web → CLI → Web · object=${created.id} version=${updated.version}`);
} finally {
  await browser.close();
}
