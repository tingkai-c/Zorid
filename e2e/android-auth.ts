import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright";

const serial = process.env.ZORID_ANDROID_SERIAL;
const webURL = process.env.ZORID_WEB_URL;
assert.ok(serial && webURL, "Set ZORID_ANDROID_SERIAL and ZORID_WEB_URL");
const origin = new URL(webURL).origin;
const appId = "dev.klac.mobile";
const adbPath = process.env.ZORID_ANDROID_ADB || "adb";
const adbPort = process.env.ZORID_ANDROID_ADB_PORT;
const screenshotDir = process.env.ZORID_SCREENSHOT_DIR || process.env.ORCA_CHAT_SCRATCH_DIR;

function adb(...args: string[]) {
  return execFileSync(adbPath, [
    ...(adbPort ? ["-P", adbPort] : []), "-s", serial!, ...args,
  ], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
}

function launch() {
  adb("shell", "am", "start", "-n", appId + "/.MainActivity");
}

function stop() {
  adb("shell", "am", "force-stop", appId);
}

function screenshot(name: string) {
  if (!screenshotDir) return;
  mkdirSync(screenshotDir, { recursive: true });
  writeFileSync(join(screenshotDir, "zorid-android-" + name + ".png"), adb("exec-out", "screencap", "-p"));
}

async function waitFor<T>(read: () => T | Promise<T>, description: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + 60_000;
  do {
    const value = await read();
    if (value) return value;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for " + description);
}

type DevToolsReply = { id: number; result?: {
  result?: { value?: unknown };
  exceptionDetails?: unknown;
}; error?: { message: string } };

async function appPage() {
  const pid = await waitFor(() => {
    try { return adb("shell", "pidof", appId).toString().trim(); }
    catch { return undefined; }
  }, "the Android app");
  const socket = "webview_devtools_remote_" + pid;
  await waitFor(() => adb("shell", "cat", "/proc/net/unix").toString().includes("@" + socket), "WebView debugging");
  const port = adb("forward", "tcp:0", "localabstract:" + socket).toString().trim();
  const base = new URL("http://127.0.0.1:" + port);
  const endpoint = await waitFor(async () => {
    try {
      const response = await fetch(new URL("/json/list", base));
      const pages = await response.json() as { type: string; url: string; webSocketDebuggerUrl: string }[];
      return pages.find(page => page.type === "page" && page.url.startsWith(origin + "/"))?.webSocketDebuggerUrl;
    } catch {
      return undefined;
    }
  }, "the Zorid WebView page");

  const url = new URL(endpoint);
  url.host = base.host;
  const connection = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    connection.addEventListener("open", () => resolve(), { once: true });
    connection.addEventListener("error", () => reject(new Error("WebView connection failed")), { once: true });
  });
  let nextId = 0;
  const pending = new Map<number, (reply: DevToolsReply) => void>();
  connection.addEventListener("message", event => {
    const reply = JSON.parse(event.data) as DevToolsReply;
    pending.get(reply.id)?.(reply);
    pending.delete(reply.id);
  });

  async function evaluate<T>(expression: string) {
    const reply = await new Promise<DevToolsReply>((resolve, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error("WebView did not answer"));
      }, 10_000);
      pending.set(id, response => {
        clearTimeout(timeout);
        resolve(response);
      });
      connection.send(JSON.stringify({
        id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true },
      }));
    });
    assert.ok(!reply.error, reply.error?.message);
    assert.equal(reply.result?.exceptionDetails, undefined, "WebView evaluation failed");
    return reply.result?.result?.value as T;
  }

  return {
    evaluate,
    text: (label: string) => evaluate<boolean>(
      "document.body?.innerText.includes(" + JSON.stringify(label) + ")",
    ),
    click: async (label: string) => {
      const clicked = await evaluate<boolean>(`(() => {
        const button = [...document.querySelectorAll("button")].find(button =>
          button.getClientRects().length && !button.disabled &&
          (button.getAttribute("aria-label") || button.textContent.trim()) === ${JSON.stringify(label)}
        );
        button?.click();
        return Boolean(button);
      })()`);
      assert.ok(clicked, "Missing visible button " + label);
    },
    close: () => {
      connection.close();
      adb("forward", "--remove", "tcp:" + port);
    },
  };
}

function isAppInFront() {
  const activities = adb("shell", "dumpsys", "activity", "activities").toString();
  return activities.split("\n").some(line => /(?:topResumedActivity=|ResumedActivity:)/.test(line) && line.includes(appId));
}

async function decide(page: Page, code: string, approve: boolean) {
  const verification = new URL("/device", origin);
  verification.searchParams.set("user_code", code);
  await page.goto(verification.href);
  assert.equal(await page.getByLabel("裝置代碼").inputValue(), code);
  await page.getByRole("button", { name: "查看授權請求", exact: true }).click();
  await page.getByText("Zorid Android", { exact: true }).waitFor();
  await page.getByRole("button", { name: approve ? "授權裝置" : "拒絕", exact: true }).click();
  await page.getByRole("heading", { name: approve ? "已授權裝置" : "已拒絕裝置授權", exact: true }).waitFor();
  if (approve) {
    const returnUrl = await page.getByRole("link", { name: "返回 Zorid 應用程式" }).getAttribute("href");
    assert.equal(returnUrl, "zorid://auth/complete");
    return returnUrl;
  }
}

function returnToApp(uri = "zorid://auth/complete") {
  adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", uri);
}

const browser = await chromium.launch({ executablePath: process.env.ZORID_ANDROID_BROWSER_PATH });
let app: Awaited<ReturnType<typeof appPage>> | undefined;
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, automaticPresenceSimulation: true,
  } });
  await page.goto(origin);
  await page.getByRole("button", { name: "建立通行金鑰", exact: true }).click();
  await page.getByRole("heading", { name: "所有物件", exact: true }).waitFor();
  const tokenResponse = await page.request.get(origin + "/api/auth/token");
  assert.equal(tokenResponse.status(), 200);
  const { token } = await tokenResponse.json() as { token: string };
  const identity = await page.request.get(origin + "/v1/me", { headers: { Authorization: "Bearer " + token } });
  assert.equal(identity.status(), 200);
  const { workspaceId } = await identity.json() as { workspaceId: string };
  assert.ok(workspaceId);

  launch();
  app = await appPage();
  const first = app;
  await waitFor(() => first.text("在瀏覽器登入"), "native sign-in");
  assert.equal(await first.evaluate("Capacitor.isPluginAvailable('ZoridNativeAuth')"), true);
  screenshot("signin");
  await first.click("在瀏覽器登入");
  const deviceCode = "document.querySelector('.native-device-code code')?.textContent";
  const code = await waitFor(() => first.evaluate<string>(deviceCode), "the device code");
  await waitFor(() => {
    const state = adb("shell", "dumpsys", "activity", "activities").toString();
    return !isAppInFront() && state.includes("dat=" + origin + "/");
  }, "the external browser");
  const returnUrl = await decide(page, code, true);
  assert.ok(returnUrl);
  returnToApp(returnUrl);
  await waitFor(isAppInFront, "the return to Zorid");
  await waitFor(() => first.text("新增第一則筆記"), "the authorized workspace");
  assert.equal(await first.evaluate("location.origin"), origin);
  const workspace = "new URL(location.href).searchParams.get('workspace')";
  assert.equal(await first.evaluate(workspace), workspaceId);
  const webCookie = await first.evaluate("fetch('/api/auth/token').then(response => response.status)");
  assert.equal(webCookie, 401, "The native session leaked into the WebView cookie jar");
  screenshot("workspace");
  const prefs = () => adb("shell", "run-as", appId, "cat", "shared_prefs/zorid-native-auth.xml").toString();
  assert.ok(prefs().includes('<string name="' + origin + '/">'));
  first.close();
  app = undefined;

  stop();
  launch();
  app = await appPage();
  const restored = app;
  await waitFor(() => restored.text("新增第一則筆記"), "the workspace after process restart");
  assert.equal(await restored.evaluate(workspace), workspaceId);
  screenshot("restored");
  await restored.evaluate(`
    [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === '展開物件側欄')?.click()
  `);
  await restored.click("登出");
  await waitFor(() => restored.text("在瀏覽器登入"), "sign-out");
  assert.ok(!prefs().includes('<string name="' + origin + '/">'));
  restored.close();
  app = undefined;

  stop();
  launch();
  app = await appPage();
  const signedOut = app;
  await waitFor(() => signedOut.text("在瀏覽器登入"), "sign-out after process restart");
  await signedOut.click("在瀏覽器登入");
  const deniedCode = await waitFor(() => signedOut.evaluate<string>(deviceCode), "a new device code");
  await decide(page, deniedCode, false);
  returnToApp();
  await waitFor(() => signedOut.text("這次登入已在瀏覽器中被拒絕。"), "denied authorization");
  screenshot("denied");
  console.log("Android browser handoff, device authorization, restart, sign-out, and denial passed.");
} finally {
  app?.close();
  await browser.close();
}
