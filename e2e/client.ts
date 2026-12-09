import type { Browser, BrowserContextOptions, Page } from "playwright";
import { spawnSync } from "node:child_process";

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running the round-trip test`);
  return value;
}

export const workspace = requireEnv("ZORID_WORKSPACE");
const apiUrl = requireEnv("ZORID_API_URL");
const baseUrl = requireEnv("ZORID_WEB_URL");
const userToken = requireEnv("ZORID_USER_TOKEN");
const agentToken = requireEnv("ZORID_AGENT_TOKEN");
const cliBinary = requireEnv("ZORID_CLI");
if (userToken === agentToken) throw new Error("The test requires separate user and agent credentials");

export interface TestObject {
  id: string;
  workspaceId: string;
  title: string;
  version: number;
  properties?: Record<string, unknown>;
}

export function cli<T = TestObject>(...args: string[]): T {
  const proc = spawnSync(cliBinary, args, {
    env: { PATH: process.env.PATH, ZORID_API_URL: apiUrl, ZORID_WORKSPACE: workspace, ZORID_TOKEN: agentToken },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(`CLI exited ${proc.status}: ${proc.stderr.toString().trim()}`);
  return JSON.parse(proc.stdout.toString());
}

export async function openObject(browser: Browser, object: TestObject, options?: BrowserContextOptions) {
  return openObjectInPage(await browser.newPage(options), object);
}

export async function runWorkspaceCommand(page: Page, name: string) {
  await page.getByRole("button", { name: "工作空間指令", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "工作空間指令" });
  await palette.getByRole("button", { name: "指令", exact: true }).click();
  await palette.getByRole("option", { name, exact: true }).click();
  await palette.waitFor({ state: "hidden" });
}

export async function openObjectInPage(page: Page, object: TestObject, entryUrl = baseUrl) {
  const url = new URL(entryUrl);
  url.searchParams.set("workspace", workspace);
  url.searchParams.set("object", object.id);
  page.setDefaultTimeout(10_000);
  await page.goto(url.toString());
  await page.getByLabel("存取權杖").fill(userToken);
  await page.getByRole("button", { name: "進入工作空間" }).click();
  await page.getByRole("heading", { name: object.title, exact: true }).waitFor();
  return page;
}
