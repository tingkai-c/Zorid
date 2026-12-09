import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, chromium, type Page } from "playwright";

const web = new URL(process.env.ZORID_WEB_URL ?? "http://localhost:5173");
const api = process.env.ZORID_API_URL ?? "http://localhost:8080";
const desktop = fileURLToPath(new URL("../desktop/", import.meta.url));
const requireDesktop = createRequire(join(desktop, "package.json"));
const temporary = process.env.ZORID_DESKTOP_AUTH_TEMPORARY === "1";
const shots = process.env.ZORID_SCREENSHOT_DIR ?? process.env.ORCA_CHAT_SCRATCH_DIR;
const directory = await mkdtemp(join(tmpdir(), "zorid-desktop-auth-"));
const login = (page: Page) => page.getByRole("button", { name: "在瀏覽器登入", exact: true });
const home = (page: Page) => page.getByRole("heading", { name: "所有物件", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function launch() {
  return _electron.launch({
    executablePath: process.env.ZORID_ELECTRON_BINARY ?? requireDesktop("electron"),
    args: [
      desktop, `--user-data-dir=${directory}`,
      ...(temporary ? ["--password-store=basic"] : []),
    ],
    env: { ...process.env, ZORID_AUTH_ORIGIN: web.origin, ZORID_API_ORIGIN: api },
    timeout: 25_000,
  });
}

async function capture(page: Page, name: string, mask: Parameters<Page["screenshot"]>[0] = {}) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  const mode = temporary ? "temporary" : "persistent";
  await page.screenshot({
    path: join(shots, `zorid-desktop-auth-${mode}-${name}.png`),
    animations: "disabled",
    ...mask,
  });
}

const browser = await chromium.launch();
let app: Awaited<ReturnType<typeof launch>> | undefined;
try {
  const context = await browser.newContext();
  const approval = await context.newPage();
  approval.setDefaultTimeout(15_000);
  const cdp = await context.newCDPSession(approval);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await approval.goto(web.href);
  await button(approval, "建立通行金鑰").click();
  await home(approval).waitFor();

  app = await launch();
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await login(page).waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page).hover();
  assert.equal(await login(page).evaluate(element => getComputedStyle(element).cursor), "pointer");
  await capture(page, "signin");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(500, 780));
  await page.waitForFunction(() => innerWidth <= 500);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(page, "signin-narrow");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 850));
  const backend = await app.evaluate(({ safeStorage }) => ({
    available: safeStorage.isEncryptionAvailable(),
    backend: process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : undefined,
  }));
  assert.equal(backend.available && !["basic_text", "unknown"].includes(backend.backend ?? ""), !temporary,
    `Unexpected encryption availability: ${JSON.stringify(backend)}`);

  // Keep the host browser association intact. Forward the native handoff to the
  // separate Chromium context with the registered virtual passkey.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async url => {
      (globalThis as typeof globalThis & { verificationURL?: string }).verificationURL = url;
    };
  });
  const validation = await page.evaluate(async () => {
    const auth = (window as Window & {
      zoridNativeAuth: { openVerification(input: { userCode: string }): Promise<void> };
    }).zoridNativeAuth;
    const unsafeURLRejected = await auth.openVerification({ userCode: "https://example.org" }).then(() => false, () => true);
    const tokenPath = await fetch("/api/auth/token").then(response => response.status);
    const logoutPath = await fetch("/api/auth/sign-out", { method: "POST" }).then(response => response.status);
    return { unsafeURLRejected, tokenPath, logoutPath };
  });
  assert.deepEqual(validation, { unsafeURLRejected: true, tokenPath: 404, logoutPath: 405 });

  async function approve() {
    await login(page).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await login(page).focus();
    assert.ok(await login(page).evaluate(element => element.matches(":focus-visible")));
    await page.keyboard.press("Enter");
    const code = page.locator(".native-device-code code");
    await code.waitFor();
    await capture(page, "awaiting-browser", { mask: [code] });

    const verification = await app.evaluate(() =>
      (globalThis as typeof globalThis & { verificationURL?: string }).verificationURL,
    );
    assert.ok(verification);
    const url = new URL(verification);
    assert.equal(url.origin, web.origin);
    assert.equal(url.pathname, "/device");
    assert.equal(url.searchParams.get("user_code"), await code.textContent());
    assert.equal(app.windows().length, 1);

    await approval.goto(url.href);
    await button(approval, "查看授權請求").click();
    await approval.getByText("Zorid 桌面版", { exact: true }).waitFor().catch(async error => {
      const alert = await approval.getByRole("alert").first().textContent({ timeout: 500 }).catch(() => null);
      if (alert) throw new Error(`Browser approval failed: ${alert}`);
      throw error;
    });
    await capture(approval, "browser-approval", { mask: [approval.locator("dd code")] });
    const receipt = page.waitForResponse(response =>
      response.url().endsWith("/api/auth/device/token") && response.ok(),
    );
    await button(approval, "授權裝置").click();
    await approval.getByRole("heading", { name: "已授權裝置", exact: true }).waitFor();
    await page.bringToFront();
    const { access_token: deviceSession } = await (await receipt).json() as { access_token?: string };
    assert.ok(deviceSession);
    await home(page).waitFor();
    return deviceSession;
  }

  const deviceSession = await approve();
  const workspace = new URL(page.url()).searchParams.get("workspace");
  assert.ok(workspace);
  await capture(page, "signed-in");

  const storedFiles = (await readdir(directory)).filter(name => /^auth-[0-9a-f]{64}$/.test(name));
  assert.equal(storedFiles.length, temporary ? 0 : 1);
  if (!temporary) {
    const encrypted = await readFile(join(directory, storedFiles[0]));
    assert.ok(encrypted.length > 0 && !encrypted.includes(deviceSession), "Device token must be encrypted on disk");
  } else {
    await page.getByText("這個裝置無法安全保存登入狀態。關閉應用程式後，需要重新登入。", { exact: true }).waitFor();
  }

  await page.reload();
  await home(page).waitFor();
  async function signOut(page: Page) {
    await button(page, "登出").click();
    await login(page).waitFor();
    const revoked = await fetch(new URL("/api/auth/token", web), { headers: { Authorization: `Bearer ${deviceSession}` } });
    assert.ok([401, 403].includes(revoked.status), "Server accepted a signed-out device session");
  }
  let unsavedSession;
  if (temporary) {
    await signOut(page);
    await capture(page, "signed-out");
    unsavedSession = await approve();
  }

  await app.close();
  app = await launch();
  const restarted = await app.firstWindow();
  if (temporary) {
    await login(restarted).waitFor();
    await capture(restarted, "restart");
    const cleanup = await fetch(new URL("/api/auth/sign-out", web), {
      method: "POST",
      headers: { Authorization: `Bearer ${unsavedSession}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.ok(cleanup.ok, "Temporary test session cleanup failed");
  } else {
    await home(restarted).waitFor();
    assert.equal(new URL(restarted.url()).searchParams.get("workspace"), workspace);
    await capture(restarted, "restart");
    await signOut(restarted);
  }
  assert.equal((await readdir(directory)).filter(name => name.startsWith("auth-")).length, 0);
  if (!temporary) {
    await capture(restarted, "signed-out");
    await app.close();
    app = await launch();
    await login(await app.firstWindow()).waitFor();
  }
  console.log(`PASS: Electron device sign-in, ${temporary ? "memory-only storage" : "encrypted restart"}, and revoked sign-out`);
} finally {
  await app?.close();
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
