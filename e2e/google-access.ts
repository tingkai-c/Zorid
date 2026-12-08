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
        return respond({ google: enabled });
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
    if (new URL(route.request().url()).pathname === "/v1/me") {
      assert.equal(route.request().headers().authorization, `Bearer ${token}`);
      return route.fulfill({ json: { actorId: "test-actor", workspaceId: "test-workspace" } });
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
  console.log("PASS: Google sign-in availability, provider failure and cancellation, device code resumption, approval, and account linking");
} finally {
  await browser.close();
}
