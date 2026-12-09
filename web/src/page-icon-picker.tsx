import { Popover } from "@base-ui/react/popover";
import { ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { ApiError, operationKey, type ObjectIcon as Icon, type Session, type WorkspaceApi, type WorkspaceObject } from "@zorid/core";
import { ObjectIcon, pageIcons } from "./object-icon";
import { cacheObject, cachedObject } from "./sync/offline";
import { Button } from "./ui/button";

const emojis = [
  ["📝", "筆記"], ["📚", "書籍"], ["💡", "靈感"], ["🎯", "目標"], ["✅", "完成"], ["📌", "圖釘"],
  ["🗂️", "分類"], ["📅", "日曆"], ["🔖", "書籤"], ["🔍", "搜尋"], ["⭐", "星號"], ["🚀", "火箭"],
  ["🎨", "設計"], ["🌱", "幼苗"], ["☕", "咖啡"], ["🏠", "家"], ["🌍", "地球"], ["✨", "閃光"],
  ["🎵", "音樂"], ["📷", "相機"], ["💻", "電腦"], ["🧪", "實驗"], ["💬", "對話"], ["❤️", "愛心"],
] as const;
const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];

export function PageIconPicker({ api, session, item, disabled, update }: {
  api: WorkspaceApi;
  session: Session;
  item: WorkspaceObject;
  disabled?: boolean;
  update: (result: WorkspaceObject) => void;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<"emoji" | "lucide">("emoji");
  const [custom, setCustom] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const keys = useRef(operationKey());
  const upload = useRef<{ file: File; key: string } | null>(null);

  async function save(getIcon: () => Icon | null | Promise<Icon | null>) {
    if (busy.current || disabled) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const icon = await getIcon();
      const result = await api.patch(item.id, { icon, version: item.version },
        keys.current(["page icon", item.id, icon, item.version]));
      void cacheObject(session, result).catch(() => {});
      update(result);
      upload.current = null;
      setCustom("");
      setOpen(false);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        try {
          update(await cachedObject(session, item.id));
          setError("已載入最新物件版本。請重新選擇圖示。");
        } catch {
          setError("物件版本已更新。請重新開啟頁面後再試一次。");
        }
      } else {
        setError(reason instanceof ApiError ? reason.message : "無法儲存圖示。請檢查網路後再試一次。");
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  function pasteEmoji(event: FormEvent) {
    event.preventDefault();
    const value = custom.trim();
    const characters = [...new Intl.Segmenter().segment(value)];
    const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
    if (characters.length !== 1 || !emoji.test(value)) {
      setError("請輸入一個表情符號。");
      return;
    }
    void save(() => ({ kind: "emoji", value }));
  }

  function saveImage(attempt: NonNullable<typeof upload.current>) {
    void save(async () => {
      const result = await api.uploadFile(attempt.file, attempt.key, AbortSignal.timeout(120_000));
      if (!result.currentVersion) throw new Error("Missing file version");
      return { kind: "image", fileId: result.id, versionId: result.currentVersion.id };
    });
  }

  return <Popover.Root open={open} onOpenChange={next => {
    if (!busy.current) {
      setOpen(next);
      setError("");
    }
  }}>
    <Popover.Trigger render={<Button variant="ghost" className="page-icon-trigger"
      aria-label={item.icon ? "變更頁面圖示" : "新增頁面圖示"} title={item.icon ? "變更頁面圖示" : "新增頁面圖示"}
      disabled={disabled || saving} />}>
      <ObjectIcon api={api} kind={item.kind} icon={item.icon} empty size={item.icon ? 32 : 18} />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner className="page-icon-positioner" align="start" sideOffset={6}>
        <Popover.Popup className="page-icon-popup" aria-busy={saving || undefined}>
          <Popover.Title>頁面圖示</Popover.Title>
          <div className="page-icon-categories" aria-label="圖示類型" role="group">
            <Button variant="ghost" aria-pressed={category === "emoji"} disabled={saving}
              onClick={() => setCategory("emoji")}>表情符號</Button>
            <Button variant="ghost" aria-pressed={category === "lucide"} disabled={saving}
              onClick={() => setCategory("lucide")}>Lucide 圖示</Button>
          </div>
          <div className="page-icon-options">
            {category === "emoji" ? emojis.map(([value, name]) =>
              <Button key={value} variant="ghost" iconOnly aria-label={name} title={name}
                aria-pressed={item.icon?.kind === "emoji" && item.icon.value === value} disabled={saving}
                onClick={() => void save(() => ({ kind: "emoji", value }))}>{value}</Button>
            ) : pageIcons.map(([value, name, Icon]) =>
              <Button key={value} variant="ghost" iconOnly aria-label={name} title={name}
                aria-pressed={item.icon?.kind === "lucide" && item.icon.value === value} disabled={saving}
                onClick={() => void save(() => ({ kind: "lucide", value }))}><Icon size={19} aria-hidden="true" /></Button>
            )}
          </div>
          {category === "emoji" && <form className="page-icon-custom" onSubmit={pasteEmoji}>
            <input aria-label="自訂表情符號" placeholder="輸入或貼上表情符號" value={custom} maxLength={32}
              disabled={saving} onChange={event => setCustom(event.currentTarget.value)} />
            <Button disabled={!custom.trim() || saving} type="submit">套用</Button>
          </form>}
          <div className="page-icon-actions">
            <Button variant="ghost" disabled={saving} onClick={() => input.current?.click()}>
              <ImagePlus size={17} aria-hidden="true" />上傳圖片
            </Button>
            {item.icon && <Button variant="ghost" disabled={saving} onClick={() => void save(() => null)}>
              <Trash2 size={16} aria-hidden="true" />移除
            </Button>}
            <input hidden ref={input} type="file" aria-label="選擇圖示圖片" accept={imageTypes.join(",")}
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!file) return;
                upload.current = null;
                if (!imageTypes.includes(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
                  setError("請選擇 5 MiB 以內的 PNG、JPEG、GIF、WebP 或 AVIF 圖片。");
                  return;
                }
                const attempt = { file, key: crypto.randomUUID() };
                upload.current = attempt;
                saveImage(attempt);
              }} />
          </div>
          {saving && <p role="status">正在儲存圖示…</p>}
          {error && <p role="alert" className="error">{error}</p>}
          {error && upload.current && <Button disabled={saving} onClick={() => {
            if (upload.current) saveImage(upload.current);
          }}>重試圖片</Button>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
