import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";

const web = new URL(process.env.ZORID_WEB_URL ?? "http://localhost:4179");
const google = "https://accounts.google.com/o/oauth2/v2/auth";
const screenshots = process.env.ZORID_SCREENSHOT_DIR;
const code = "ZORI-TEST";
const token = `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 300 })).toString("base64url")}.signature`;

async function capture(page: Page, name: string) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, `zorid-google-${name}.png`), animations: "disabled" });
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  let enabled = false;
  let signupMode = "private";
  let providersUnavailable = false;
  let signedIn = false;
  let linked = false;
  let approved = false;
  let googleAction: "fail" | "cancel" | "continue" = "continue";
  let oauth: { callbackURL: string; errorCallbackURL: string; provider: string } | undefined;
  let linking = false;

  await context.route(new URL("/api/auth/**", web).href, async route => {
    const url = new URL(route.request().url());
    const respond = (json: unknown, status = 200) => route.fulfill({ json, status });
    switch (url.pathname) {
      case "/api/auth/token":
        return signedIn ? respond({ token }) : respond({ error: "unauthorized" }, 401);
      case "/api/auth/providers":
        return providersUnavailable ? respond({ error: "unavailable" }, 503) : respond({ google: enabled, signupMode });
      case "/api/auth/sign-in/social":
      case "/api/auth/link-social":
        oauth = route.request().postDataJSON();
        linking = url.pathname.endsWith("/link-social");
        return googleAction === "fail" ? respond({ message: "Unavailable" }, 503) : respond({ redirect: true, url: google });
      case "/api/auth/list-accounts":
        return respond(linked ? [{ providerId: "google" }] : []);
      case "/api/auth/device":
        assert.equal(url.searchParams.get("user_code"), code);
        return respond({ user_code: code, client_id: "zorid-cli", status: "pending" });
      case "/api/auth/device/approve":
        assert.deepEqual(route.request().postDataJSON(), { userCode: code });
        approved = true;
        return respond({ success: true });
      default:
        return respond({}, 404);
    }
  });
  await context.route(new URL("/v1/**", web).href, route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/v1/me") {
      assert.equal(route.request().headers().authorization, `Bearer ${token}`);
      return route.fulfill({ json: { actorId: "test-actor", workspaceId: "test-workspace" } });
    }
    if (pathname === "/v1/workspaces/test-workspace/objects" && route.request().method() === "POST") {
      assert.deepEqual(route.request().postDataJSON(), { title: "我的第一則筆記" });
      return route.fulfill({
        status: 201,
        json: { id: "test-note", workspaceId: "test-workspace", title: "我的第一則筆記", kind: "object", version: 1 },
      });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await context.route(google, async route => {
    assert.ok(oauth);
    const returning = new URL(googleAction === "cancel" ? oauth.errorCallbackURL : oauth.callbackURL, web);
    if (googleAction === "cancel") {
      returning.searchParams.set("error", "access_denied");
      returning.searchParams.set("error_description", "Provider supplied detail");
    } else {
      signedIn = true;
      if (linking) linked = true;
    }
    await route.fulfill({ status: 302, headers: { location: returning.href } });
  });

  const signIn = page.getByRole("button", { name: "使用 Google 帳戶登入", exact: true });
  const passkey = page.getByRole("button", { name: "使用通行金鑰登入", exact: true });
  const disabledResponse = page.waitForResponse("**/api/auth/providers");
  await page.goto(web.href);
  await disabledResponse;
  await passkey.waitFor();
  assert.equal(await signIn.count(), 0);

  enabled = true;
  googleAction = "fail";
  await page.reload();
  await signIn.waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await signIn.evaluate(element => element === document.activeElement));
  assert.equal(await signIn.evaluate(element => getComputedStyle(element).cursor), "pointer");
  await capture(page, "signin-desktop");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").filter({ hasText: "無法開啟 Google 登入" }).waitFor();
  assert.ok(await passkey.isEnabled());
  assert.equal(oauth?.provider, "google");
  assert.equal(oauth?.callbackURL, "/");

  googleAction = "cancel";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const device = new URL("/device", web);
  device.searchParams.set("user_code", code);
  await page.goto(device.href);
  await signIn.hover();
  assert.equal(await signIn.evaluate(element => getComputedStyle(element).transitionDuration), "0s");
  await capture(page, "device-signin-narrow");
  await signIn.click();
  await page.getByRole("alert").filter({ hasText: "未完成 Google 登入" }).waitFor();
  assert.equal(page.url(), device.href);
  assert.equal(await page.getByText("Provider supplied detail").count(), 0);

  googleAction = "continue";
  await signIn.click();
  const input = page.getByRole("textbox", { name: "裝置代碼" });
  await input.waitFor();
  assert.equal(await input.inputValue(), code);
  await page.getByRole("button", { name: "查看授權請求" }).click();
  await page.getByRole("button", { name: "授權裝置", exact: true }).click();
  await page.getByRole("heading", { name: "已授權裝置", exact: true }).waitFor();
  assert.ok(approved);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(web.href);
  const settings = page.getByRole("button", { name: "帳戶設定" });
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "帳戶設定" });
  await dialog.getByRole("button", { name: "連結 Google 帳戶" }).waitFor();
  await capture(page, "account-settings");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await settings.evaluate(element => element === document.activeElement));
  await settings.click();
  googleAction = "cancel";
  await dialog.getByRole("button", { name: "連結 Google 帳戶" }).click();
  await dialog.getByRole("alert").filter({ hasText: "未完成 Google 帳戶連結" }).waitFor();
  assert.equal(linked, false);
  googleAction = "continue";
  await dialog.getByRole("button", { name: "連結 Google 帳戶" }).click();
  await dialog.getByRole("status").filter({ hasText: "已連結 Google 帳戶" }).waitFor();
  assert.ok(linked);
  assert.equal(new URL(page.url()).searchParams.has("google_auth"), false);

  signupMode = "self-service";
  signedIn = false;
  providersUnavailable = true;
  await page.goto(web.href);
  const continueGoogle = page.getByRole("button", { name: "使用 Google 帳戶繼續", exact: true });
  const createPasskey = page.getByRole("button", { name: "建立通行金鑰", exact: true });
  const welcome = page.getByRole("heading", { name: "歡迎使用 Zorid", exact: true });
  await page.getByRole("alert").filter({ hasText: "無法載入登入選項" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "建立工作空間", exact: true }).count(), 0);
  providersUnavailable = false;
  await page.getByRole("button", { name: "重試", exact: true }).click();
  await welcome.waitFor();
  await page.reload();
  await welcome.waitFor();
  for (const button of [continueGoogle, createPasskey, passkey]) {
    await page.keyboard.press("Tab");
    assert.ok(await button.evaluate(element => element === document.activeElement));
  }
  assert.equal(await page.locator(".token-access").count(), 0);
  assert.equal(await page.getByLabel("初始設定碼").count(), 0);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await capture(page, "welcome-desktop");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await createPasskey.hover();
  assert.equal(await createPasskey.evaluate(element => getComputedStyle(element).transitionDuration), "0s");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await capture(page, "welcome-narrow");

  const legacy = new URL("?workspace=test-workspace", web);
  await page.goto(legacy.href);
  await page.getByLabel("Workspace ID").waitFor();
  assert.equal(await page.getByLabel("Workspace ID").inputValue(), "test-workspace");
  assert.equal(await page.getByRole("button", { name: "建立工作空間", exact: true }).count(), 0);

  enabled = false;
  await page.goto(web.href);
  await createPasskey.waitFor();
  assert.equal(await continueGoogle.count(), 0);

  enabled = true;
  await page.goto(web.href);
  await continueGoogle.click();
  await page.getByRole("heading", { name: "所有物件", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("workspace"), "test-workspace");
  const firstNote = page.getByRole("button", { name: "新增第一則筆記" });
  await firstNote.waitFor();
  await capture(page, "first-workspace-narrow");
  await page.setViewportSize({ width: 1440, height: 900 });
  await capture(page, "first-workspace-desktop");
  await firstNote.click();
  await page.getByRole("heading", { name: "新增物件", exact: true }).waitFor();
  await page.getByLabel("標題").fill("我的第一則筆記");
  await page.getByRole("button", { name: "建立", exact: true }).click();
  await page.waitForURL(url => url.searchParams.get("object") === "test-note");

  signedIn = false;
  approved = false;
  await page.goto(device.href);
  await page.getByRole("heading", { name: "登入以授權裝置", exact: true }).waitFor();
  await createPasskey.waitFor();
  assert.equal(await page.getByLabel("初始設定碼").count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "device-welcome-narrow");
  await continueGoogle.click();
  await input.waitFor();
  assert.equal(await input.inputValue(), code);
  assert.equal(approved, false);
  await page.getByRole("button", { name: "查看授權請求" }).click();
  assert.equal(approved, false);
  await page.getByRole("button", { name: "授權裝置", exact: true }).click();
  await page.getByRole("heading", { name: "已授權裝置", exact: true }).waitFor();
  assert.equal(approved, true);

  console.log("PASS: private Google sign-in, cancellation, device approval and linking, and self-service onboarding into a new workspace");
} finally {
  await browser.close();
}
