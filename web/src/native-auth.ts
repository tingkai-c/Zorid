type NativeAuthPlugin = {
  openVerification(input: { userCode: string }): Promise<void>;
  saveSession(input: { token: string }): Promise<void | { persistent?: boolean }>;
  getJWT(): Promise<{ token: string; persistent?: boolean }>;
  signOut(): Promise<void>;
};

type Platform = "desktop" | "android" | "ios";
export type NativeAuth = NativeAuthPlugin & { platform: Platform };

const pluginName = "ZoridNativeAuth";

export function nativeAuth(): NativeAuth | undefined {
  const host = window as Window & {
    zoridNativeAuth?: NativeAuth;
    Capacitor?: {
      getPlatform(): string;
      isNativePlatform(): boolean;
      isPluginAvailable(name: string): boolean;
      Plugins?: Record<string, NativeAuthPlugin | undefined>;
    };
  };
  if (host.zoridNativeAuth?.platform === "desktop") return host.zoridNativeAuth;

  const capacitor = host.Capacitor;
  if (!capacitor?.isNativePlatform?.() || !capacitor.isPluginAvailable?.(pluginName)) return;
  const platform = capacitor.getPlatform();
  const plugin = capacitor.Plugins?.[pluginName];
  if (!plugin || (platform !== "ios" && platform !== "android")) return;
  return {
    platform,
    openVerification: input => plugin.openVerification(input),
    saveSession: input => plugin.saveSession(input),
    getJWT: () => plugin.getJWT(),
    signOut: () => plugin.signOut(),
  };
}

export function nativeErrorCode(reason: unknown) {
  if (reason && typeof reason === "object" && "code" in reason) return reason.code;
}
