import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as settle } from "node:timers/promises";
import { _electron } from "playwright";

const directory = await mkdtemp(join(tmpdir(), "zorid-macos-window-"));
const shots = join(import.meta.dirname, "test-results/macos-window");
const binary = join(import.meta.dirname, "../desktop/dist",
  `Zorid-darwin-${process.arch}/Zorid.app/Contents/MacOS/Zorid`);
const token = `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.fixture`;

const fixture = createServer((request, response) => {
  const body = request.url === "/v1/me" ? { actorId: "mac-window-test", workspaceId: "demo-workspace" } : { items: [], total: 0 };
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
});
await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
const address = fixture.address();
assert.ok(address && typeof address !== "string");

let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
try {
  await mkdir(shots, { recursive: true });
  const windowIDBinary = join(directory, "window-id");
  execFileSync("swiftc", [join(import.meta.dirname, "desktop-macos-window.swift"), "-o", windowIDBinary]);
  app = await _electron.launch({
    executablePath: binary,
    args: [`--user-data-dir=${directory}`],
    env: { ...process.env, ZORID_API_ORIGIN: `http://127.0.0.1:${address.port}` },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const nativeWindow = await app.browserWindow(page);
  const macWindow = page.locator(":root[data-mac-window]");
  await macWindow.waitFor();
  const launchPID = await app.evaluate(() => process.pid);

  async function capture(name: string, differentFrom?: Buffer) {
    await nativeWindow.evaluate(window => { window.show(); window.focus(); });
    await page.screenshot({ animations: "disabled" });
    const id = execFileSync(windowIDBinary, [String(launchPID)], { encoding: "utf8" }).trim();
    const path = join(shots, name + ".png");
    // WindowServer publishes frames separately from Chromium's compositor.
    for (let attempt = 0; attempt < 8; attempt++) {
      await settle(250);
      execFileSync("/usr/sbin/screencapture", ["-x", "-o", "-l", id, path]);
      const image = await readFile(path);
      if (!differentFrom?.equals(image)) return image;
    }
    throw new Error(`Native capture did not update for ${name}`);
  }

  const getBounds = () => nativeWindow.evaluate(window => ({
    outer: window.getBounds(), content: window.getContentBounds(), traffic: window.getWindowButtonPosition(),
  }));
  const bounds = await getBounds();
  assert.equal(bounds.outer.y, bounds.content.y, "Web content should start at the window's top edge");
  assert.deepEqual(bounds.traffic, { x: 16, y: 18 });
  await button("在瀏覽器登入").waitFor();
  assert.equal(await page.locator("body").evaluate(body => getComputedStyle(body, "::before").getPropertyValue("app-region")), "drag");
  await capture("signin");

  // Replace the session lookup for this visual test with an isolated local fixture.
  await app.evaluate(({ ipcMain }, token) => {
    ipcMain.removeHandler("zorid-native-auth:getJWT");
    ipcMain.handle("zorid-native-auth:getJWT", () => ({ result: { token, persistent: true } }));
  }, token);
  await page.reload();
  await page.getByRole("heading", { name: "所有物件", exact: true }).waitFor();
  const close = button("收合物件側欄");
  const open = button("展開物件側欄");
  const sidebarTop = page.locator(".sidebar-top");
  await close.waitFor();
  assert.equal(await sidebarTop.evaluate(element => getComputedStyle(element).getPropertyValue("app-region")), "drag");
  assert.equal(await close.evaluate(element => getComputedStyle(element).getPropertyValue("app-region")), "no-drag");
  assert.ok((await close.boundingBox())!.x >= 88);
  const expanded = await capture("workspace");

  const tabs = page.getByRole("tab");
  await button("新增分頁").click();
  await page.locator("dialog[open].command-dialog").waitFor();
  await page.keyboard.press("Escape");
  await tabs.nth(1).waitFor();
  await page.keyboard.press("Meta+w");
  await tabs.nth(1).waitFor({ state: "detached" });

  await close.click();
  await open.waitFor();
  assert.ok((await open.boundingBox())!.x >= 88);
  const tabList = page.getByRole("tablist");
  assert.ok((await tabList.boundingBox())!.x >= 180);
  assert.equal(await tabList.evaluate(element => getComputedStyle(element).getPropertyValue("app-region")), "no-drag");
  await capture("workspace-sidebar-closed", expanded);
  await open.click();
  await close.waitFor();

  await nativeWindow.evaluate(window => window.setFullScreen(true));
  await page.locator(":root[data-mac-fullscreen]").waitFor();
  assert.ok((await close.boundingBox())!.x < 88);
  await nativeWindow.evaluate(window => window.setFullScreen(false));
  await page.locator(":root[data-mac-fullscreen]").waitFor({ state: "detached" });
  assert.ok((await close.boundingBox())!.x >= 88);

  await nativeWindow.evaluate(window => { window.setSize(500, 680); window.center(); });
  await page.waitForFunction(() => innerWidth <= 500);
  await open.click();
  await close.waitFor();
  assert.ok((await close.boundingBox())!.x >= 88);
  await capture("workspace-narrow");
  const narrowWidth = await page.evaluate(() => innerWidth);
  await page.mouse.click(narrowWidth - 16, 24);
  await open.waitFor();
  await open.click();
  await close.waitFor();

  if (execFileSync(windowIDBinary, ["can-post"], { encoding: "utf8" }).trim() === "true") {
    const initial = (await getBounds()).outer;
    const dragX = initial.x + 220;
    const dragY = initial.y + 25;
    execFileSync(windowIDBinary, ["drag", ...[dragX, dragY, dragX + 60, dragY].map(String)]);
    await settle(350);
    const moved = (await getBounds()).outer;
    assert.notEqual(moved.x, initial.x, "Dragging the sidebar header should move the native window");
    execFileSync(windowIDBinary, ["click", String(moved.x + 46), String(moved.y + 25)]);
    await settle(850);
    assert.ok(await nativeWindow.evaluate(window => window.isMinimized()), "The native yellow button should minimize the window");
    await nativeWindow.evaluate(window => { window.restore(); window.focus(); });
    console.log("System pointer events moved the window and clicked its native minimize button.");
  } else {
    console.log("System pointer event injection is unavailable on this runner.");
  }

  await page.keyboard.press("Escape");
  await open.waitFor();
  console.log("Native window geometry, sign-in, sidebar interactions, and fullscreen passed.");
} finally {
  await app?.close();
  fixture.close();
  await rm(directory, { force: true, recursive: true });
}
