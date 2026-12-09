import { useEffect, useRef, useState, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { ApiError, type Session } from "@zorid/core";
import { Button } from "./ui/button";
import { GoogleButton, startGoogle, useAuthProviders, useGoogleReturn } from "./google-access";
import { browserAuthClient, authRequest, signedOut } from "./workspace-session";

export function AccessPage({ title, children, welcome = false, native = false }: {
  title: string;
  children: ReactNode;
  welcome?: boolean;
  native?: boolean;
}) {
  return <main className={welcome ? "login-main welcome-access" : native ? "login-main native-access" : "login-main"}>
    <section className="sheet access-page" aria-labelledby="access-heading">
      <h1 id="access-heading">{title}</h1>
      {children}
    </section>
  </main>;
}

export function SignInAccess({ onConnect, device = false, children, fallback, requestedWorkspace }: {
  onConnect: () => Promise<void>;
  device?: boolean;
  children?: ReactNode;
  fallback?: ReactNode;
  requestedWorkspace?: string | null;
}) {
  const [registering, setRegistering] = useState(false);
  const [code, setCode] = useState("");
  const { providers, retry } = useAuthProviders();
  const googleEnabled = providers?.google === true;
  const selfService = providers?.signupMode === "self-service";
  const googleReturn = useGoogleReturn("sign-in");
  const [pending, setPending] = useState<"sign-in" | "create" | "google">();
  const [error, setError] = useState(googleReturn === "error" ? "未完成 Google 登入。請重試。" : "");
  const busy = Boolean(pending);
  const registrationCode = useRef<HTMLInputElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (registering) registrationCode.current?.focus();
    else if (returnFocus.current) signInButton.current?.focus();
  }, [registering]);

  async function authenticate(intent: "sign-in" | "create") {
    setError("");
    if (!window.PublicKeyCredential) {
      setError("此瀏覽器無法使用通行金鑰。請用支援通行金鑰的瀏覽器開啟 Zorid。");
      return;
    }
    setPending(intent);
    let errorMessage = intent === "create" ? "未完成通行金鑰設定。請重試。" : "登入未完成。請確認已為 Zorid 儲存通行金鑰後重試。";
    try {
      if (intent === "create" && registering) {
        errorMessage = "無法驗證初始設定碼。請確認代碼後重試。";
        await authRequest("/bootstrap", { code: code.trim() });
        errorMessage = "未完成通行金鑰設定。請重試。";
      }
      const result = intent === "create"
        ? await browserAuthClient().passkey.addPasskey({ name: "Zorid", createSession: true })
        : await browserAuthClient().signIn.passkey();
      if (result.error) throw new Error(result.error.message);
      errorMessage = "無法載入工作空間。請重新整理頁面後重試。";
      await onConnect();
    } catch {
      setError(errorMessage);
    } finally {
      setPending(undefined);
    }
  }

  async function authenticateWithGoogle() {
    setError("");
    setPending("google");
    try {
      await startGoogle("sign-in");
    } catch {
      setError("無法開啟 Google 登入。請重試。");
      setPending(undefined);
    }
  }

  if (providers === undefined) return <AccessPage title={device ? "登入以授權裝置" : "登入 Zorid"}>
    <p role="status">載入登入選項中…</p>
  </AccessPage>;

  if (providers === null) return <AccessPage title={device ? "登入以授權裝置" : "登入 Zorid"}>
    <p role="alert">無法載入登入選項。請檢查網路連線後重試。</p>
    <div className="actions">
      <Button variant="solid" onClick={retry}>重試</Button>
    </div>
    {requestedWorkspace && fallback}
    {device && <a href="/">返回工作空間</a>}
  </AccessPage>;

  if (selfService && (device || !requestedWorkspace)) return <AccessPage
    title={device ? "登入以授權裝置" : "歡迎使用 Zorid"} welcome={!device}>
    {children}
    <div className="welcome-options">
      {googleEnabled && <GoogleButton disabled={busy} onClick={() => void authenticateWithGoogle()}>
        {pending === "google" ? "前往 Google…" : "使用 Google 帳戶繼續"}
      </GoogleButton>}
      <Button variant={googleEnabled ? "outline" : "solid"} disabled={busy} onClick={() => void authenticate("create")}>
        <KeyRound size={17} aria-hidden="true" />{pending === "create" ? "設定中…" : "建立通行金鑰"}
      </Button>
      <Button variant="ghost" disabled={busy} onClick={() => void authenticate("sign-in")}>
        {pending === "sign-in" ? "登入中…" : "使用通行金鑰登入"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {device && <a href="/">返回工作空間</a>}
  </AccessPage>;

  return <AccessPage title={device ? "登入以授權裝置" : registering ? "建立 Zorid 工作空間" : "登入 Zorid"}>
    {children}
    {registering ? <form onSubmit={event => { event.preventDefault(); void authenticate("create"); }}>
      <label>初始設定碼
        <input ref={registrationCode} type="password" name="bootstrap-code" required autoComplete="off"
          value={code} disabled={busy} onChange={event => setCode(event.target.value)} />
      </label>
      <div className="actions">
        <Button type="submit" variant="solid" disabled={busy || !code.trim()}>
          <KeyRound size={17} aria-hidden="true" />{busy ? "設定中…" : "建立通行金鑰"}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => {
          returnFocus.current = true;
          setRegistering(false);
          setCode("");
          setError("");
        }}>返回登入</Button>
      </div>
    </form> : <div className={googleEnabled ? "actions sign-in-options" : "actions"}>
      {googleEnabled && <GoogleButton disabled={busy} onClick={() => void authenticateWithGoogle()}>
        {pending === "google" ? "前往 Google…" : "使用 Google 帳戶登入"}
      </GoogleButton>}
      <Button ref={signInButton} variant="solid" disabled={busy} onClick={() => void authenticate("sign-in")}>
        <KeyRound size={17} aria-hidden="true" />{pending === "sign-in" ? "登入中…" : "使用通行金鑰登入"}
      </Button>
      {!device && !selfService && <Button variant="ghost" disabled={busy} onClick={() => {
        setError("");
        setRegistering(true);
      }}>建立工作空間</Button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {!registering && fallback}
    {device && <a href="/">返回工作空間</a>}
  </AccessPage>;
}

type DeviceRequest = { user_code: string; status: "pending" | "approved" | "denied"; client_id?: string; scope?: string };

const deviceClients: Record<string, string> = {
  "zorid-desktop": "Zorid 桌面版",
  "zorid-android": "Zorid Android",
  "zorid-ios": "Zorid iPhone 或 iPad",
};

export function DeviceAccess({ expired }: { expired: () => void }) {
  const [code, setCode] = useState(() => new URLSearchParams(window.location.search).get("user_code") ?? "");
  const [review, setReview] = useState<DeviceRequest>();
  const [decision, setDecision] = useState<"approve" | "deny">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const approvalHeading = useRef<HTMLHeadingElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (review) approvalHeading.current?.focus();
  }, [review]);

  async function verify() {
    setBusy(true);
    setError("");
    try {
      const params = new URLSearchParams({ user_code: code.trim().toUpperCase() });
      const request = await authRequest<DeviceRequest>("/device?" + params);
      if (request.status !== "pending" || !request.client_id) {
        setError("這個授權請求已處理或無法使用。請在裝置上取得新代碼。");
        return;
      }
      setReview(request);
    } catch (reason) {
      if (signedOut(reason)) { expired(); return; }
      setError(reason instanceof ApiError && reason.status === 400
        ? "代碼錯誤或已過期。請核對裝置上顯示的代碼。"
        : "無法讀取授權請求。請重試。");
    } finally {
      setBusy(false);
    }
  }

  async function decide(next: "approve" | "deny") {
    if (!review) return;
    setBusy(true);
    setError("");
    try {
      await authRequest("/device/" + next, { userCode: review.user_code });
      setDecision(next);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) { expired(); return; }
      setError("無法送出決定。若代碼已過期，請在裝置上取得新代碼。");
    } finally {
      setBusy(false);
    }
  }

  if (decision) return <AccessPage title={decision === "approve" ? "已授權裝置" : "已拒絕裝置授權"}>
    <p role="status">{decision === "approve" ? "返回裝置，繼續操作。" : "這個裝置無法使用這次請求取得存取權。"}</p>
    {decision === "approve" && (review?.client_id === "zorid-android" || review?.client_id === "zorid-ios") &&
      <a href="zorid://auth/complete">返回 Zorid 應用程式</a>}
    <a href="/">返回工作空間</a>
  </AccessPage>;

  return <AccessPage title="裝置授權">
    {review ? <>
      <h2 ref={approvalHeading} tabIndex={-1}>確認授權請求</h2>
      <dl>
        <dt>裝置代碼</dt><dd><code>{review.user_code}</code></dd>
        <dt>應用程式</dt><dd>{deviceClients[review.client_id ?? ""] ?? review.client_id}</dd>
        {review.scope && <><dt>要求權限</dt><dd>{review.scope}</dd></>}
      </dl>
      <p>核對裝置上顯示的代碼。請只授權你自己發起的請求。</p>
      <div className="actions">
        <Button variant="solid" disabled={busy} onClick={() => void decide("approve")}>授權裝置</Button>
        <Button variant="outline" disabled={busy} onClick={() => void decide("deny")}>拒絕</Button>
        <Button variant="ghost" disabled={busy} onClick={() => {
          setReview(undefined);
          setError("");
          requestAnimationFrame(() => codeInput.current?.focus());
        }}>更改代碼</Button>
      </div>
    </> : <>
      <p>輸入你要授權的裝置上顯示的代碼。</p>
      <form onSubmit={event => { event.preventDefault(); void verify(); }}>
        <label>裝置代碼
          <input ref={codeInput} name="userCode" autoComplete="off" autoCapitalize="characters" spellCheck={false}
            value={code} disabled={busy} onChange={event => setCode(event.target.value)} required />
        </label>
        <Button type="submit" variant="solid" disabled={busy || !code.trim()}>
          {busy ? "查詢中…" : "查看授權請求"}
        </Button>
      </form>
    </>}
    {error && <p role="alert">{error}</p>}
    <a href="/">返回工作空間</a>
  </AccessPage>;
}

export function TokenAccess({ onConnect, native = false }: { onConnect: (session: Session) => void; native?: boolean }) {
  const [initialWorkspace] = useState(() => new URLSearchParams(window.location.search).get("workspace") ?? "");
  const [workspaceId, setWorkspace] = useState(initialWorkspace);
  const [token, setToken] = useState("");
  const expanded = (!native && !window.PublicKeyCredential) || Boolean(initialWorkspace);
  return <details className="token-access" open={expanded || undefined}>
    <summary>使用存取權杖</summary>
    <form onSubmit={event => {
      event.preventDefault();
      if (workspaceId.trim() && token.trim()) onConnect({ workspaceId: workspaceId.trim(), token: token.trim() });
    }}>
      <label>Workspace ID
        <input required name="workspace" autoCapitalize="none" spellCheck={false}
          value={workspaceId} onChange={event => setWorkspace(event.target.value)} />
      </label>
      <label>存取權杖
        <input required name="token" type="password" autoComplete="off"
          value={token} onChange={event => setToken(event.target.value)} />
      </label>
      <Button type="submit" variant="outline" disabled={!workspaceId.trim() || !token.trim()}>進入工作空間</Button>
    </form>
  </details>;
}
