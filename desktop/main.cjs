const { statSync } = require("node:fs");
const { readFile } = require("node:fs/promises");
const { isIP } = require("node:net");
const { extname, resolve, sep } = require("node:path");
const { app, BrowserWindow, net, protocol, session } = require("electron");
const { registerNativeAuth } = require("./native-auth.cjs");

// Keep the renderer origin so existing IndexedDB and localStorage remain accessible.
const appScheme = "klac";
const appURL = `${appScheme}://app/`;
const webRoot = app.isPackaged
  ? resolve(process.resourcesPath, "web")
  : resolve(__dirname, "../web/dist");
const mimeTypes = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const pagePolicy = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "frame-src blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
const forwardedHeaders = [
  "authorization", "content-type", "idempotency-key", "x-zorid-filename", "x-zorid-sha256",
  "x-klac-filename", "x-klac-sha256",
];

protocol.registerSchemesAsPrivileged([{
  scheme: appScheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

if (!app.commandLine.hasSwitch("user-data-dir")) {
  const legacyUserData = resolve(app.getPath("appData"), "Klac");
  if (statSync(legacyUserData, { throwIfNoEntry: false })?.isDirectory()) {
    app.setPath("userData", legacyUserData);
    app.setPath("sessionData", legacyUserData);
  }
}

function getOrigin(name, fallback) {
  const url = new URL(process.env[`ZORID_${name}_ORIGIN`] || process.env[`KLAC_${name}_ORIGIN`] || fallback);
  const loopback = ["localhost", "[::1]"].includes(url.hostname) ||
    (isIP(url.hostname) === 4 && url.hostname.startsWith("127."));
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.href !== url.origin + "/") {
    throw new Error(`ZORID_${name}_ORIGIN must be an HTTPS or loopback HTTP origin.`);
  }
  return url.origin;
}

async function forwardApi(request, url, origin, allowedHeaders = forwardedHeaders) {
  const headers = new Headers();
  for (const name of allowedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const options = {
    method: request.method,
    headers,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: request.signal,
  };
  if (request.body) {
    options.body = request.body;
    options.duplex = "half";
  }
  try {
    const response = await net.fetch(origin + url.pathname + url.search, options);
    const headers = new Headers({
      "cache-control": "no-store",
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
    });
    for (const name of ["content-type", "content-disposition", "x-zorid-sha256", "x-klac-sha256"]) {
      const value = response.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return Response.error();
  }
}

async function loadAsset(url) {
  const pathname = decodeURIComponent(url.pathname);
  const path = resolve(webRoot, pathname === "/" ? "index.html" : "." + pathname);
  if (!path.startsWith(webRoot + sep)) return new Response(null, { status: 404 });

  const contents = await readFile(path);
  return new Response(contents, {
    headers: {
      "content-type": mimeTypes[extname(path)] || "application/octet-stream",
      "content-security-policy": pagePolicy,
      "x-content-type-options": "nosniff",
    },
  });
}

async function handleRequest(request, apiOrigin, authOrigin) {
  try {
    const url = new URL(request.url);
    if (url.host !== "app" || url.username || url.password) {
      return new Response(null, { status: 404 });
    }
    if (["/api/auth/device/code", "/api/auth/device/token"].includes(url.pathname)) {
      if (request.headers.get("sec-fetch-mode") === "navigate") return new Response(null, { status: 403 });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (url.search) return new Response(null, { status: 400 });
      return forwardApi(request, url, authOrigin, ["content-type"]);
    }
    if (url.pathname.startsWith("/v1/")) {
      if (request.headers.get("sec-fetch-mode") === "navigate") return new Response(null, { status: 403 });
      return forwardApi(request, url, apiOrigin);
    }
    if (request.method !== "GET") return new Response(null, { status: 405 });
    return await loadAsset(url);
  } catch {
    return new Response(null, { status: 404 });
  }
}

function isAppPage(destination) {
  const url = URL.parse(destination);
  return url?.protocol === `${appScheme}:` && url.host === "app" && url.pathname === "/"
    && !url.username && !url.password;
}

function allowPermission(permission, details) {
  return permission === "clipboard-sanitized-write" && details.isMainFrame
    && isAppPage(details.requestingUrl);
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 850,
    autoHideMenuBar: true,
    ...(process.platform === "darwin" && {
      titleBarStyle: "hidden",
      trafficLightPosition: { x: 16, y: 18 },
    }),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      plugins: true,
      preload: resolve(__dirname, "preload.cjs"),
    },
  });
  if (process.platform === "darwin") {
    const sendFullScreen = () => window.webContents.send("zorid-window-fullscreen", window.isFullScreen());
    window.webContents.on("did-finish-load", sendFullScreen);
    window.on("enter-full-screen", sendFullScreen);
    window.on("leave-full-screen", sendFullScreen);
  }
  let workspaceTabsActive = false;
  window.webContents.ipc.on("zorid-workspace-tabs", (event, active) => {
    if (event.senderFrame && event.senderFrame === window.webContents.mainFrame && isAppPage(event.senderFrame.url)) {
      workspaceTabsActive = active === true;
    }
  });
  window.webContents.on("before-input-event", (_event, input) => {
    const primary = process.platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
    const closeTab = workspaceTabsActive && primary && !input.alt && !input.shift && input.key.toLowerCase() === "w";
    window.webContents.setIgnoreMenuShortcuts(closeTab);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, destination) => {
    if (!isAppPage(destination)) event.preventDefault();
  });
  void window.loadURL(appURL);
}

app.whenReady().then(() => {
  const apiOrigin = getOrigin("API", "https://api.zorid.app");
  const authOrigin = getOrigin("AUTH", "https://web.zorid.app");
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(allowPermission(permission, details));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, _origin, details) => {
    return allowPermission(permission, details);
  });
  protocol.handle(appScheme, (request) => handleRequest(request, apiOrigin, authOrigin));
  registerNativeAuth(authOrigin, isAppPage);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error) => {
  console.error(error.message);
  app.exit(1);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
