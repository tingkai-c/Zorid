import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { ApiError } from "@zorid/core";
import { AccessPage } from "./access-page";
import { requestDeviceAuthorization } from "./device-authorization";
import { nativeErrorCode, type NativeAuth } from "./native-auth";
import { Button } from "./ui/button";
import { signedOut } from "./workspace-session";

type Flow =
  | { phase: "idle" | "requesting" | "saving" | "connecting" }
  | { phase: "waiting"; userCode: string }
  | { phase: "failed"; message: string; saved?: boolean };

function approvalError(reason: unknown) {
  if (reason instanceof ApiError) {
    if (reason.code === "access_denied") return "這次登入已在瀏覽器中被拒絕。";
    if (reason.code === "expired_token") return "裝置代碼已過期。請重新登入以取得新代碼。";
  }
  return "無法完成裝置授權。請檢查網路連線後重試。";
}

export function NativeSignIn({ auth, onConnect, children, fallback }: {
  auth: NativeAuth;
  onConnect: () => Promise<void>;
  children?: ReactNode;
  fallback?: ReactNode;
}) {
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });
  const [browserError, setBrowserError] = useState("");
  const active = useRef<AbortController | null>(null);
  const settling = useRef(false);
  const status = useRef<HTMLParagraphElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const opening = useRef<AbortController | null>(null);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (flow.phase === "waiting") status.current?.focus();
    else if (flow.phase === "failed" || (flow.phase === "idle" && returnFocus.current)) {
      startButton.current?.focus();
      returnFocus.current = false;
    }
  }, [flow.phase]);

  async function openBrowser(userCode: string, attempt: AbortController) {
    if (opening.current === attempt) return;
    opening.current = attempt;
    setOpeningBrowser(true);
    setBrowserError("");
    try {
      await auth.openVerification({ userCode });
    } catch {
      if (!attempt.signal.aborted) setBrowserError("無法開啟瀏覽器。請再試一次。");
    } finally {
      if (opening.current === attempt) {
        opening.current = null;
        setOpeningBrowser(false);
      }
    }
  }

  async function connect(attempt: AbortController) {
    settling.current = true;
    setFlow({ phase: "connecting" });
    try {
      await onConnect();
    } catch (reason) {
      if (!attempt.signal.aborted) {
        setFlow({
          phase: "failed",
          message: signedOut(reason)
            ? "登入已過期。請重新授權裝置。"
            : "裝置已授權，但暫時無法載入工作空間。請重試。",
          saved: !signedOut(reason),
        });
      }
    }
  }

  async function start() {
    if (active.current) return;
    const attempt = new AbortController();
    active.current = attempt;
    const { signal } = attempt;
    setBrowserError("");
    try {
      if (flow.phase === "failed" && flow.saved) {
        await connect(attempt);
        return;
      }
      setFlow({ phase: "requesting" });
      const request = await requestDeviceAuthorization(auth.platform, signal);
      signal.throwIfAborted();
      setFlow({ phase: "waiting", userCode: request.userCode });
      void openBrowser(request.userCode, attempt);
      const token = await request.poll();
      signal.throwIfAborted();
      settling.current = true;
      setFlow({ phase: "saving" });
      try {
        await auth.saveSession({ token });
      } catch (reason) {
        if (!signal.aborted) setFlow({
          phase: "failed",
          message: nativeErrorCode(reason) === "secure_storage_unavailable"
            ? "無法存取本機安全儲存空間。請確認裝置設定後重試。"
            : "無法儲存登入狀態。請重試。",
        });
        return;
      }
      if (!signal.aborted) await connect(attempt);
    } catch (reason) {
      if (!signal.aborted) setFlow({ phase: "failed", message: approvalError(reason) });
    } finally {
      if (active.current === attempt) {
        settling.current = false;
        active.current = null;
      }
    }
  }

  function cancel() {
    if (settling.current) return;
    active.current?.abort();
    active.current = null;
    returnFocus.current = true;
    setFlow({ phase: "idle" });
  }

  const busy = flow.phase !== "idle" && flow.phase !== "failed";
  const canCancel = flow.phase === "waiting" || flow.phase === "requesting";
  return <AccessPage title="登入 Zorid" native>
    {children}
    {flow.phase === "waiting" ? <>
      <p ref={status} tabIndex={-1}>請在瀏覽器登入，核對裝置代碼後授權，再返回 Zorid。</p>
      <dl className="native-device-code">
        <dt>裝置代碼</dt>
        <dd><code>{flow.userCode}</code></dd>
      </dl>
      <p role="status">等待瀏覽器授權…</p>
      {browserError && <p role="alert">{browserError}</p>}
    </> : <>
      {!busy && <p>在系統瀏覽器使用 Google 帳戶或通行金鑰登入。</p>}
      {flow.phase === "requesting" && <p role="status">正在取得裝置代碼…</p>}
      {flow.phase === "saving" && <p role="status">正在儲存登入狀態…</p>}
      {flow.phase === "connecting" && <p role="status">正在載入工作空間…</p>}
      {flow.phase === "failed" && <p role="alert">{flow.message}</p>}
    </>}
    <div className="actions">
      {!busy && <Button ref={startButton} variant="solid" onClick={() => void start()}>
        {flow.phase === "failed" && flow.saved ? "重試載入工作空間" : <>
          <ExternalLink size={17} aria-hidden="true" />{flow.phase === "failed" ? "重新在瀏覽器登入" : "在瀏覽器登入"}
        </>}
      </Button>}
      {flow.phase === "waiting" && <Button variant="outline" disabled={openingBrowser} onClick={() => {
        if (active.current) void openBrowser(flow.userCode, active.current);
      }}>重新開啟瀏覽器</Button>}
      {canCancel && <Button variant="ghost" onClick={cancel}>取消登入</Button>}
    </div>
    {!busy && fallback}
  </AccessPage>;
}
