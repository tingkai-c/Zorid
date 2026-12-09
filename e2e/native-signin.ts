import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";

const web = new URL(process.env.ZORID_WEB_URL ?? "http://localhost:8088");
const startName = "在瀏覽器登入";
const retryName = "重新在瀏覽器登入";

async function nativePage(browser: Browser, platform: "desktop" | "android") {
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: platform === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 844 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  let openedCode = "";
  let bearer = "";
  let saves = 0;
  let browserTokenRequests = 0;
  const consoleMessages: string[] = [];
  page.on("console", message => consoleMessages.push(message.text()));
  page.on("request", request => {
    if (["/api/auth/token", "/api/auth/sign-out"].includes(new URL(request.url()).pathname)) {
      browserTokenRequests++;
    }
  });
  async function auth(path: string, token: string, method = "GET") {
    return fetch(new URL("/api/auth/" + path, web), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(method === "POST" && { Origin: web.origin, "Content-Type": "application/json" }),
      },
      ...(method === "POST" && { body: "{}" }),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
  }
  // Playwright's host process stands in for secure storage and the native HTTP client.
  await page.exposeFunction("recordVerification", (userCode: string) => { openedCode = userCode; });
  await page.exposeFunction("storeNativeBearer", (token: string) => {
    assert.ok(token, "Native bridge did not receive a device session");
    bearer = token;
    saves++;
    return { persistent: true };
  });
  await page.exposeFunction("fetchNativeJWT", async () => {
    if (!bearer) return { token: "" };
    const response = await auth("token", bearer);
    assert.equal(response.status, 200, "Device session could not obtain an API JWT");
    const { token } = await response.json() as { token: string };
    assert.ok(token && token !== bearer, "Expected a separate short-lived API JWT");
    return { token, persistent: true };
  });
  await page.exposeFunction("signOutNative", async () => {
    assert.ok(bearer, "Sign-out did not have a saved session");
    const response = await auth("sign-out", bearer, "POST");
    assert.equal(response.status, 200, "Device sign-out failed");
    const revoked = await auth("token", bearer);
    assert.ok([401, 403].includes(revoked.status), "Device session remained usable after revocation");
    bearer = "";
  });
  await page.addInitScript(platform => {
    const host = window as Window & {
      recordVerification(code: string): Promise<void>;
      storeNativeBearer(token: string): Promise<{ persistent: boolean }>;
      fetchNativeJWT(): Promise<{ token: string; persistent?: boolean }>;
      signOutNative(): Promise<void>;
    };
    const plugin = {
      openVerification: ({ userCode }: { userCode: string }) => host.recordVerification(userCode),
      saveSession: ({ token }: { token: string }) => host.storeNativeBearer(token),
      getJWT: () => host.fetchNativeJWT(),
      signOut: () => host.signOutNative(),
    };
    if (platform === "desktop") {
      Object.assign(host, { zoridNativeAuth: { platform, ...plugin } });
    } else {
      Object.assign(host, {
        Capacitor: {
          getPlatform: () => platform,
          isNativePlatform: () => true,
          isPluginAvailable: (name: string) => name === "ZoridNativeAuth",
          Plugins: { ZoridNativeAuth: plugin },
        },
      });
    }
  }, platform);
  return {
    context, page,
    openedCode: () => openedCode,
    saves: () => saves,
    async assertIsolated() {
      assert.equal(browserTokenRequests, 0, "Native renderer used browser session endpoints");
      assert.equal((await context.cookies()).length, 0, "Native renderer acquired a browser cookie");
      assert.ok(bearer, "Expected a signed-in device session");
      assert.ok(consoleMessages.every(message => !message.includes(bearer)), "Device session leaked into renderer logs");
      const exposed = await page.evaluate(token => [
        location.href, document.documentElement.innerHTML,
        ...Object.values(localStorage), ...Object.values(sessionStorage),
      ].some(value => typeof value === "string" && value.includes(token)), bearer);
      assert.equal(exposed, false, "Device session leaked into renderer web storage, markup, or URL");
    },
  };
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function start(page: Page, name = startName) {
  await button(page, name).click();
  const code = page.locator(".native-device-code code");
  await code.waitFor();
  return (await code.textContent())?.trim() ?? "";
}

async function verifyPolling(browser: Browser) {
  const { context, page, saves } = await nativePage(browser, "desktop");
  try {
    await page.clock.install();
    let polls = 0;
    await page.route("**/api/auth/device/code", route => {
      assert.deepEqual(route.request().postDataJSON(), { client_id: "zorid-desktop" });
      return route.fulfill({ json: { device_code: "polling-fixture", user_code: "TEST-CODE", interval: 1, expires_in: 10 } });
    });
    await page.route("**/api/auth/device/token", route => {
      polls++;
      assert.deepEqual(route.request().postDataJSON(), {
        client_id: "zorid-desktop",
        device_code: "polling-fixture",
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
      return route.fulfill({ status: 400, json: { error: polls === 1 ? "slow_down" : "authorization_pending" } });
    });

    await page.goto(web.href);
    await button(page, startName).waitFor();
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    await start(page);
    await button(page, "取消登入").click();
    await page.locator("button:focus").filter({ hasText: startName }).waitFor();
    await page.clock.fastForward(11_000);
    assert.equal(polls, 0, "Canceled attempt continued polling");

    await start(page);
    const slowed = page.waitForResponse("**/api/auth/device/token");
    await page.clock.fastForward(1_100);
    await (await slowed).finished();
    await page.clock.fastForward(5_000);
    assert.equal(polls, 1, "slow_down did not increase the next poll interval");
    const pending = page.waitForResponse("**/api/auth/device/token");
    await page.clock.fastForward(1_100);
    await (await pending).finished();
    await page.clock.fastForward(3_000);
    await page.getByRole("alert").filter({ hasText: "裝置代碼已過期" }).waitFor();
    await button(page, retryName).waitFor();
    assert.equal(polls, 2, "Expired attempt continued polling");
    assert.equal(saves(), 0, "Unapproved attempt saved a device session");
  } finally {
    await context.close();
  }
}

async function verifyApproval(browser: Browser) {
  const native = await nativePage(browser, "android");
  const approvalContext = await browser.newContext({ serviceWorkers: "block" });
  try {
    const approvalPage = await approvalContext.newPage();
    approvalPage.setDefaultTimeout(20_000);
    const cdp = await approvalContext.newCDPSession(approvalPage);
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

    const workspace = (page: Page) => page.getByRole("heading", { name: "所有物件", exact: true });
    await approvalPage.goto(web.href);
    await button(approvalPage, "建立通行金鑰").click();
    await workspace(approvalPage).waitFor();
    const workspaceId = new URL(approvalPage.url()).searchParams.get("workspace");
    assert.ok(workspaceId, "Passkey registration did not open a workspace");

    async function decide(approve: boolean, action: string) {
      const code = await start(native.page, action);
      assert.ok(code && code === native.openedCode(), "External browser did not receive the displayed one-time code");
      const verification = new URL("/device", web);
      verification.searchParams.set("user_code", native.openedCode());
      await approvalPage.goto(verification.href);
      const input = approvalPage.getByLabel("裝置代碼");
      assert.ok(await input.inputValue() === code, "Verification page did not preserve the one-time code");
      const review = approvalPage.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/device");
      await button(approvalPage, "查看授權請求").click();
      assert.equal((await review).status(), 200, "Device review failed. Use a dedicated auth service for this test.");
      await approvalPage.getByText("Zorid Android", { exact: true }).waitFor();
      await button(approvalPage, approve ? "授權裝置" : "拒絕").click();
      if (approve) {
        const link = approvalPage.getByRole("link", { name: "返回 Zorid 應用程式" });
        assert.equal(await link.getAttribute("href"), "zorid://auth/complete");
      } else {
        await approvalPage.getByRole("heading", { name: "已拒絕裝置授權", exact: true }).waitFor();
      }
    }

    await native.page.goto(web.href);
    await decide(false, startName);
    await native.page.getByRole("alert").filter({ hasText: "被拒絕" }).waitFor();
    assert.equal(native.saves(), 0, "Denied attempt saved a device session");
    await decide(true, retryName);
    await workspace(native.page).waitFor();
    assert.equal(new URL(native.page.url()).searchParams.get("workspace"), workspaceId);
    await native.assertIsolated();

    await native.page.reload();
    await workspace(native.page).waitFor();
    assert.equal(new URL(native.page.url()).searchParams.get("workspace"), workspaceId);
    assert.equal(native.saves(), 1, "Reload repeated device authorization");
    await native.assertIsolated();

    const sidebar = button(native.page, "展開物件側欄");
    if (await sidebar.isVisible()) await sidebar.click();
    await button(native.page, "登出").click();
    await button(native.page, startName).waitFor();
    await native.page.reload();
    await button(native.page, startName).waitFor();

    await approvalPage.goto(web.href);
    await workspace(approvalPage).waitFor();
    assert.equal(new URL(approvalPage.url()).searchParams.get("workspace"), workspaceId);
  } finally {
    await approvalContext.close();
    await native.context.close();
  }
}

const browser = await chromium.launch();
try {
  await verifyPolling(browser);
  const providers = await fetch(new URL("/api/auth/providers", web));
  assert.equal(providers.status, 200, "Start the authenticated Zorid stack before running native sign-in");
  const { signupMode } = await providers.json() as { signupMode: string };
  assert.equal(signupMode, "self-service", "Set ZORID_SIGNUP_MODE=self-service on the test server");
  await verifyApproval(browser);
  console.log("PASS: native cancellation, polling backoff and expiry, passkey approval and denial, reload and revoking sign-out");
} finally {
  await browser.close();
}
