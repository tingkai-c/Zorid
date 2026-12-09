const { contextBridge, ipcRenderer } = require("electron");

if (process.isMainFrame) {
  if (process.platform === "darwin") {
    window.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dataset.macWindow = "";
    }, { once: true });
    ipcRenderer.on("zorid-window-fullscreen", (_event, fullScreen) => {
      document.documentElement.toggleAttribute("data-mac-fullscreen", fullScreen);
    });
  }

  async function invoke(name, payload) {
    const { result, error } = await ipcRenderer.invoke(`zorid-native-auth:${name}`, payload);
    if (error) {
      const ErrorType = error === "network_error" ? TypeError : Error;
      throw Object.assign(new ErrorType(error), { code: error });
    }
    return result;
  }

  contextBridge.exposeInMainWorld("zoridNativeAuth", {
    platform: "desktop",
    openVerification: (payload) => invoke("openVerification", payload),
    saveSession: (payload) => invoke("saveSession", payload),
    getJWT: () => invoke("getJWT"),
    signOut: () => invoke("signOut"),
  });
  ipcRenderer.send("zorid-workspace-tabs", false);
  contextBridge.exposeInMainWorld("zoridDesktop", {
    setWorkspaceTabsActive: (active) => ipcRenderer.send("zorid-workspace-tabs", active === true),
  });
}
