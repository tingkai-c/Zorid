import assert from "node:assert/strict";
import { chromium } from "playwright";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running the round-trip test`);
  return value;
}

const workspace = required("KLAC_WORKSPACE");
const apiUrl = required("KLAC_API_URL");
const baseUrl = required("KLAC_WEB_URL");
const userToken = required("KLAC_USER_TOKEN");
const agentToken = required("KLAC_AGENT_TOKEN");
const cliBinary = required("KLAC_CLI");
if (userToken === agentToken) throw new Error("The test requires separate user and agent credentials");

interface WorkspaceObject {
  id: string;
  workspaceId: string;
  title: string;
  version: number;
}

function cli(...args: string[]): WorkspaceObject {
  const proc = Bun.spawnSync([cliBinary, "object", ...args], {
    env: {
      PATH: process.env.PATH,
      KLAC_API_URL: apiUrl,
      KLAC_WORKSPACE: workspace,
      KLAC_TOKEN: agentToken,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(`CLI exited ${proc.exitCode}: ${proc.stderr.toString().trim()}`);
  return JSON.parse(proc.stdout.toString());
}

const browser = await chromium.launch();
try {
  const runId = crypto.randomUUID();
  const created = cli("create", "--title", "小林", "--key", runId);
  assert.equal(created.workspaceId, workspace);
  assert.ok(created.id);
  assert.equal(cli("create", "--title", "小林", "--key", runId).id, created.id);

  const url = new URL(baseUrl);
  url.searchParams.set("workspace", workspace);
  url.searchParams.set("object", created.id);
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(url.toString());
  await page.getByLabel("存取權杖").fill(userToken);
  await page.getByRole("button", { name: "進入工作空間" }).click();
  await page.getByRole("heading", { name: "小林", exact: true }).waitFor();

  const webTitle = "小林 · Web 存檔";
  await page.getByLabel("標題").fill(webTitle);
  await page.getByRole("button", { name: "儲存標題" }).click();
  await page.getByText("已儲存。", { exact: true }).waitFor();
  const observed = cli("get", "--id", created.id);
  assert.equal(observed.id, created.id);
  assert.equal(observed.title, webTitle);
  assert.equal(observed.version, created.version + 1);

  const agentTitle = "小林 · CLI 存檔";
  const updated = cli("update", "--id", created.id, "--title", agentTitle,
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
