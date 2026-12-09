const { contextBridge, ipcRenderer } = require("electron");

if (process.isMainFrame) {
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
}
