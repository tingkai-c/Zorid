import { ApiError } from "@zorid/core";
import { authRequest } from "./workspace-session";
import type { NativeAuth } from "./native-auth";

type DeviceGrant = {
  device_code: string;
  user_code: string;
  expires_in: number;
  interval?: number;
};

const grantType = "urn:ietf:params:oauth:grant-type:device_code";

export async function requestDeviceAuthorization(platform: NativeAuth["platform"], signal: AbortSignal) {
  const clientId = "zorid-" + platform;
  const grant = await authRequest<DeviceGrant>("/device/code", { client_id: clientId }, signal);
  if (typeof grant.device_code !== "string" || !grant.device_code ||
    typeof grant.user_code !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(grant.user_code) ||
    !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 ||
    (grant.interval !== undefined && (!Number.isSafeInteger(grant.interval) || grant.interval < 0))) {
    throw new Error("無法取得裝置代碼。");
  }

  const expiresAt = Date.now() + grant.expires_in * 1000;
  return {
    userCode: grant.user_code,
    poll: () => pollDeviceAuthorization(grant, clientId, expiresAt, signal),
  };
}

function waitForPoll(nextPoll: number, expiresAt: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let timer: number | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      signal.removeEventListener("abort", check);
    };
    function check() {
      clearTimeout(timer);
      const now = Date.now();
      if (signal.aborted) {
        cleanup();
        reject(signal.reason);
      } else if (now >= expiresAt) {
        cleanup();
        reject(new ApiError(400, "expired_token", "裝置代碼已過期。"));
      } else if (now >= nextPoll && document.visibilityState === "visible") {
        cleanup();
        resolve();
      } else {
        const wakeAt = document.visibilityState === "visible" ? Math.min(nextPoll, expiresAt) : expiresAt;
        timer = window.setTimeout(check, Math.min(wakeAt - now, 2_147_483_647));
      }
    }
    signal.addEventListener("abort", check);
    document.addEventListener("visibilitychange", check);
    check();
  });
}

async function pollDeviceAuthorization(grant: DeviceGrant, clientId: string, expiresAt: number, signal: AbortSignal) {
  let interval = (grant.interval || 5) * 1000;
  let delay = interval;
  let nextPoll = expiresAt - grant.expires_in * 1000 + delay;
  while (true) {
    await waitForPoll(nextPoll, expiresAt, signal);
    try {
      const { access_token } = await authRequest<{ access_token?: string }>("/device/token", {
        grant_type: grantType,
        device_code: grant.device_code,
        client_id: clientId,
      }, signal);
      signal.throwIfAborted();
      if (typeof access_token !== "string" || !access_token) throw new Error("無法完成裝置授權。");
      return access_token;
    } catch (reason) {
      signal.throwIfAborted();
      if (reason instanceof ApiError && ["slow_down", "authorization_pending"].includes(reason.code)) {
        if (reason.code === "slow_down") interval += 5000;
        delay = interval;
      } else if (reason instanceof TypeError || (reason instanceof DOMException && reason.name === "TimeoutError")) {
        delay *= 2;
      } else {
        throw reason;
      }
      nextPoll = Date.now() + delay;
    }
  }
}
