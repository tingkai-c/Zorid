const { createHash, randomUUID } = require("node:crypto");
const { readFile, rename, rm, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { app, BrowserWindow, ipcMain, net, safeStorage, shell } = require("electron");

function authError(code) {
  return Object.assign(new Error(code), { code });
}

function encryptionAvailable() {
  return safeStorage.isEncryptionAvailable() && (
    process.platform !== "linux" || !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend())
  );
}

function sessionStorage(authOrigin) {
  const originDigest = createHash("sha256").update(authOrigin).digest("hex");
  const sessionFile = join(app.getPath("userData"), `auth-${originDigest}`);
  let temporaryToken;

  return {
    async read() {
      if (temporaryToken) return { token: temporaryToken, persistent: false };
      let encrypted;
      try {
        encrypted = await readFile(sessionFile);
      } catch (error) {
        if (error.code === "ENOENT") return { token: "" };
        throw authError("secure_storage_unavailable");
      }
      try {
        if (!encryptionAvailable()) throw authError("secure_storage_unavailable");
        return { token: safeStorage.decryptString(encrypted), persistent: true };
      } catch {
        throw authError("secure_storage_unavailable");
      }
    },
    async save(token) {
      if (!encryptionAvailable()) {
        await this.clear();
        temporaryToken = token;
        return { persistent: false };
      }
      const pendingFile = `${sessionFile}-${randomUUID()}.tmp`;
      try {
        await writeFile(pendingFile, safeStorage.encryptString(token), { mode: 0o600, flag: "wx" });
        await rename(pendingFile, sessionFile);
      } catch {
        throw authError("secure_storage_unavailable");
      } finally {
        await rm(pendingFile, { force: true });
      }
      temporaryToken = undefined;
      return { persistent: true };
    },
    async clear() {
      await rm(sessionFile, { force: true });
      temporaryToken = undefined;
    },
  };
}

async function authRequest(origin, path, token, method = "GET") {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (method === "POST") headers["Content-Type"] = "application/json";
  try {
    return await net.fetch(`${origin}/api/auth/${path}`, {
      method,
      headers,
      ...(method === "POST" ? { body: "{}" } : {}),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw authError("network_error");
  }
}

function registerNativeAuth(authOrigin, isAppPage) {
  const storage = sessionStorage(authOrigin);
  let pending = Promise.resolve();

  function handle(name, run) {
    ipcMain.handle(`zorid-native-auth:${name}`, async ({ sender, senderFrame }, payload) => {
      const window = BrowserWindow.fromWebContents(sender);
      if (!window || !senderFrame || senderFrame !== sender.mainFrame || !isAppPage(senderFrame.url)) {
        return { error: "untrusted_frame" };
      }

      // Order writes, refresh, and revocation so a concurrent IPC call cannot revive a cleared session.
      const operation = pending.then(async () => {
        try {
          if (window.isDestroyed() || senderFrame.detached || !isAppPage(senderFrame.url)) {
            return { error: "untrusted_frame" };
          }
          return { result: await run(payload, window) };
        } catch (error) {
          const code = [
            "invalid_user_code", "invalid_token", "browser_unavailable", "network_error",
            "secure_storage_unavailable", "auth_error",
          ].includes(error.code) ? error.code : "auth_error";
          return { error: code };
        }
      });
      pending = operation;
      return operation;
    });
  }

  handle("openVerification", async (payload) => {
    const userCode = payload?.userCode;
    if (typeof userCode !== "string" || !/^[a-z0-9-]{1,64}$/i.test(userCode)) {
      throw authError("invalid_user_code");
    }
    const verification = new URL("/device", authOrigin);
    verification.searchParams.set("user_code", userCode);
    try {
      await shell.openExternal(verification.href);
    } catch {
      throw authError("browser_unavailable");
    }
  });

  handle("saveSession", async (payload, window) => {
    const token = payload?.token;
    if (typeof token !== "string" || !/^[!-~]{1,4096}$/.test(token)) {
      throw authError("invalid_token");
    }
    const result = await storage.save(token);
    if (!window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
    return result;
  });

  handle("getJWT", async () => {
    const stored = await storage.read();
    if (!stored.token) return { token: "" };

    const response = await authRequest(authOrigin, "token", stored.token);
    if ([401, 403].includes(response.status)) {
      await storage.clear();
      return { token: "" };
    }
    const result = response.ok ? await response.json().catch(() => null) : null;
    if (typeof result?.token !== "string" || !result.token) throw authError("auth_error");
    return { token: result.token, persistent: stored.persistent };
  });

  handle("signOut", async () => {
    const stored = await storage.read();
    if (stored.token) {
      const response = await authRequest(authOrigin, "sign-out", stored.token, "POST");
      if (!response.ok && ![401, 403].includes(response.status)) throw authError("auth_error");
      await response.body?.cancel();
    }
    await storage.clear();
  });
}

module.exports = { registerNativeAuth };
