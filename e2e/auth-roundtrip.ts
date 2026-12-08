import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running the auth round trip`);
  return value;
}

const webURL = new URL(requireEnv("ZORID_WEB_URL"));
const apiURL = process.env.ZORID_API_URL ?? webURL.origin;
const authURL = process.env.ZORID_AUTH_URL ?? webURL.origin;
const cli = requireEnv("ZORID_CLI");
const bootstrapCode = requireEnv("ZORID_BOOTSTRAP_CODE");
const screenshots = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;

function runCLI(configHome: string, ...args: string[]) {
  // Subsequent commands use the locally saved server and credentials.
  const child = spawn(cli, args, {
    env: {
      PATH: process.env.PATH,
      XDG_CONFIG_HOME: configHome,
      ...(args[0] === "login" && { ZORID_API_URL: apiURL, ZORID_AUTH_URL: authURL }),
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 75_000,
  });
  let stdout = "";
  let stderr = "";
  let finished = false;
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const exited = new Promise<{ status: number | null; stdout: string; stderr: string; error?: Error }>(resolve => {
    child.once("error", error => {
      finished = true;
      resolve({ status: null, stdout, stderr, error });
    });
    child.once("close", status => {
      finished = true;
      resolve({ status, stdout, stderr });
    });
  });
  return { child, exited, finished: () => finished, stderr: () => stderr };
}

async function cliJSON<T>(configHome: string, ...args: string[]) {
  const result = await runCLI(configHome, ...args).exited;
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `CLI ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim()}`);
  return JSON.parse(result.stdout) as T;
}

async function capture(page: Page, name: string, mask: Locator[] = []) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({
    path: join(screenshots, `zorid-auth-${name}.png`),
    animations: "disabled",
    mask,
    maskColor: "#d4d4d4",
  });
}

async function withDeviceLogin(page: Page, configHome: string, approve: boolean) {
  const login = runCLI(configHome, "login", "--no-browser");
  try {
    let verificationURL: string | undefined;
    let code: string | undefined;
    const instructionDeadline = Date.now() + 10_000;
    while (!login.finished() && Date.now() < instructionDeadline) {
      const stderr = login.stderr();
      verificationURL = stderr.match(/^Open (https?:\/\/[^\s]+)$/m)?.[1];
      code = stderr.match(/^Enter code ([^\s]+)$/m)?.[1];
      if (verificationURL && code) break;
      await Bun.sleep(100);
    }
    assert.ok(verificationURL && code, "CLI login did not show a verification URL and device code");

    const url = new URL(verificationURL);
    assert.equal(url.origin, webURL.origin);
    await page.goto(url.toString());
    const deviceCode = page.getByLabel("裝置代碼");
    await deviceCode.fill(code);
    await page.getByRole("button", { name: "查看授權請求", exact: true }).click();
    const decision = page.getByRole("button", { name: approve ? "授權裝置" : "拒絕", exact: true });
    await page.getByText("zorid-cli", { exact: true }).waitFor();
    await page.locator("h2:focus", { hasText: "確認授權請求" }).waitFor();
    await capture(page, approve ? "device-approval" : "device-denial-narrow", [page.locator("dd code")]);
    if (approve) {
      await page.keyboard.press("Tab");
      assert.ok(await decision.evaluate(element => element === document.activeElement));
      await page.keyboard.press("Enter");
    } else {
      await decision.click();
    }
    await page.getByRole("heading", { name: approve ? "已授權裝置" : "已拒絕裝置授權", exact: true }).waitFor();

    const result = await login.exited;
    if (result.error) throw result.error;
    if (!approve) {
      assert.notEqual(result.status, null, "Denied CLI login timed out");
      assert.notEqual(result.status, 0, "Denied CLI login unexpectedly succeeded");
      assert.equal(result.stdout.trim(), "");
      assert.ok(result.stderr.includes("device authorization was denied"), "CLI did not report the device denial");
      return;
    }
    assert.equal(result.status, 0, "Approved CLI login failed");
    return JSON.parse(result.stdout) as { workspaceId: string; actorId: string };
  } finally {
    login.child.kill();
    await login.exited;
  }
}

const fixture = await mkdtemp(join(tmpdir(), "zorid-auth-e2e-"));
const approvedConfig = join(fixture, "approved");
const deniedConfig = join(fixture, "denied");
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto(webURL.toString());
  const signIn = page.getByRole("button", { name: "使用通行金鑰登入", exact: true });
  await signIn.waitFor();
  await capture(page, "signin");
  await page.getByRole("button", { name: "建立工作空間", exact: true }).click();
  const setupCode = page.getByLabel("初始設定碼");
  const createPasskey = page.getByRole("button", { name: "建立通行金鑰", exact: true });
  await setupCode.fill(bootstrapCode + "-invalid");
  await createPasskey.click();
  await page.getByRole("alert").filter({ hasText: "無法驗證初始設定碼" }).waitFor();
  await setupCode.fill(bootstrapCode);
  await createPasskey.click();
  await page.getByRole("heading", { name: "所有物件", exact: true }).waitFor();
  const workspaceId = new URL(page.url()).searchParams.get("workspace");
  assert.ok(workspaceId, "Passkey signup did not enter a workspace");
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  assert.equal(credentials.length, 1, "No passkey was registered on the virtual authenticator");

  await page.getByRole("button", { name: "登出", exact: true }).click();
  await signIn.waitFor();
  await page.reload();
  await signIn.click();
  await page.getByRole("heading", { name: "所有物件", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("workspace"), workspaceId);

  const session = await withDeviceLogin(page, approvedConfig, true);
  assert.equal(session?.workspaceId, workspaceId);
  assert.ok(session?.actorId);

  const title = `CLI 登入測試 ${crypto.randomUUID()}`;
  const created = await cliJSON<{ id: string; workspaceId: string }>(
    approvedConfig, "object", "create", "--title", title, "--key", crypto.randomUUID(),
  );
  assert.equal(created.workspaceId, workspaceId);
  assert.ok(created.id);
  const objectURL = new URL(webURL);
  objectURL.searchParams.set("workspace", workspaceId);
  objectURL.searchParams.set("object", created.id);
  await page.goto(objectURL.toString());
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  const webTitle = `${title} · Web`;
  await page.getByLabel("標題").fill(webTitle);
  await page.getByLabel("標題").press("Enter");
  await page.getByText("已儲存。", { exact: true }).waitFor();
  const observed = await cliJSON<{ id: string; title: string }>(approvedConfig, "object", "get", "--id", created.id);
  assert.equal(observed.id, created.id);
  assert.equal(observed.title, webTitle);
  await capture(page, "shared-workspace");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withDeviceLogin(page, deniedConfig, false);
  const deniedRead = await runCLI(deniedConfig, "object", "get", "--id", created.id).exited;
  if (deniedRead.error) throw deniedRead.error;
  assert.notEqual(deniedRead.status, null, "CLI read timed out after denial");
  assert.notEqual(deniedRead.status, 0, "Denied CLI profile could read the workspace");
  assert.equal(deniedRead.stdout.trim(), "");
  console.log("PASS: passkey signup and sign-in, CLI device approval, shared workspace write and read, device denial");
} finally {
  await browser.close();
  await rm(fixture, { recursive: true, force: true });
}
