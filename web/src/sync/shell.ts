/// <reference types="vite/client" />

export function registerOfflineShell() {
  // The desktop host can always load its bundled shell, including offline.
  if (import.meta.env.PROD && location.protocol !== "klac:" && "serviceWorker" in navigator) {
    const path = new URL(import.meta.env.BASE_URL + "offline-shell.js", location.origin);
    void navigator.serviceWorker.register(path).catch((error) => {
      console.warn("無法安裝離線工作空間。", error);
    });
  }
}
