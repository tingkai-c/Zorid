import { Dialog } from "@base-ui/react/dialog";
import { Settings } from "lucide-react";
import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "./ui/button";
import { browserAuthClient, authRequest } from "./workspace-session";

const flowKey = "google_auth";

type AuthProviders = { google: boolean; signupMode?: "private" | "self-service" };

export function useAuthProviders() {
  const [providers, setProviders] = useState<AuthProviders | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void authRequest<AuthProviders>("/providers").then(providers => {
      if (active) setProviders(providers);
    }).catch(() => {
      if (active) setProviders(null);
    });
    return () => { active = false; };
  }, [attempt]);
  function retry() {
    setProviders(undefined);
    setAttempt(current => current + 1);
  }
  return { providers, retry };
}

export function useGoogleReturn(flow: "sign-in" | "link") {
  const [result] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get(flowKey) !== flow) return undefined;
    return params.has("error") ? "error" : "success";
  });
  useEffect(() => {
    if (!result) return;
    const url = new URL(window.location.href);
    url.searchParams.delete(flowKey);
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");
    history.replaceState(history.state, "", url);
  }, [result]);
  return result;
}

export async function startGoogle(flow: "sign-in" | "link") {
  const callback = new URL(window.location.href);
  callback.searchParams.delete(flowKey);
  callback.searchParams.delete("error");
  callback.searchParams.delete("error_description");
  const callbackURL = callback.pathname + callback.search + callback.hash;
  callback.searchParams.set(flowKey, flow);
  const errorCallbackURL = callback.pathname + callback.search + callback.hash;
  const request = {
    provider: "google" as const,
    callbackURL: flow === "link" ? errorCallbackURL : callbackURL,
    errorCallbackURL,
    fetchOptions: { signal: AbortSignal.timeout(10_000) },
  };
  const result = flow === "link" ? await browserAuthClient().linkSocial(request) : await browserAuthClient().signIn.social(request);
  if (result.error || !result.data?.redirect || !result.data.url) throw new Error("Google authorization failed.");
}

export function GoogleButton({ children, ...props }: ComponentProps<typeof Button>) {
  return <Button {...props} variant="outline" className="google-button">
    <img src="/google-g.png" alt="" width={20} height={20} />
    {children}
  </Button>;
}

export function GoogleSettings() {
  const { providers } = useAuthProviders();
  const enabled = providers?.google === true;
  const returned = useGoogleReturn("link");
  const [open, setOpen] = useState(Boolean(returned));
  const [linked, setLinked] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(returned === "error" ? "未完成 Google 帳戶連結。請重試。" : "");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!enabled || !open) return;
    let active = true;
    void authRequest<{ providerId: string }[]>("/list-accounts").then(accounts => {
      if (active) setLinked(accounts.some(account => account.providerId === "google"));
    }).catch(() => {
      if (active) setError("無法查詢帳戶連結。請重試。");
    });
    return () => { active = false; };
  }, [enabled, open, reload]);

  async function link() {
    setError("");
    setBusy(true);
    try {
      await startGoogle("link");
    } catch {
      setError("無法開啟 Google 帳戶連結。請重試。");
      setBusy(false);
    }
  }

  if (!enabled) return null;
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger render={<Button variant="ghost" iconOnly className="shell-icon" aria-label="帳戶設定" title="帳戶設定" />}>
      <Settings size={18} aria-hidden="true" />
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="account-settings-backdrop" />
      <Dialog.Popup className="account-settings">
        <Dialog.Title>帳戶設定</Dialog.Title>
        <Dialog.Description>連結 Google 帳戶後，即可使用該帳戶登入目前的 Zorid 工作空間。</Dialog.Description>
        {linked ? <p role="status">已連結 Google 帳戶。</p> : linked === false ?
          <GoogleButton disabled={busy} onClick={() => void link()}>
            {busy ? "前往 Google…" : "連結 Google 帳戶"}
          </GoogleButton> : !error && <p role="status">確認帳戶連結中…</p>}
        {error && <p role="alert">{error}</p>}
        {error && linked === undefined && <Button onClick={() => { setError(""); setReload(count => count + 1); }}>重試</Button>}
        <Dialog.Close render={<Button variant="ghost" />}>關閉</Dialog.Close>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
