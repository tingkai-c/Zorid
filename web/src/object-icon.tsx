import {
  Archive, BookOpen, CalendarDays, Camera, CircleCheck, ClipboardList, File, FileText, Flag,
  Folder, Globe, Hash, Heart, ImagePlus, Layers3, Lightbulb, Link, MapPin, Music2, Pencil,
  Plus, Star, Table2, Tag, Target, Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { WorkspaceApi, WorkspaceObject } from "@zorid/core";
import "./object-icon.css";

export const pageIcons = [
  ["file-text", "文件", FileText], ["book-open", "書籍", BookOpen], ["folder", "資料夾", Folder],
  ["table-2", "表格", Table2], ["clipboard-list", "清單", ClipboardList], ["pencil", "筆記", Pencil],
  ["archive", "封存", Archive], ["calendar-days", "日曆", CalendarDays], ["camera", "相機", Camera],
  ["image-plus", "圖片", ImagePlus], ["circle-check", "完成", CircleCheck], ["flag", "旗標", Flag],
  ["globe", "地球", Globe], ["hash", "編號", Hash], ["heart", "愛心", Heart],
  ["layers-3", "圖層", Layers3], ["lightbulb", "靈感", Lightbulb], ["link", "連結", Link],
  ["map-pin", "地點", MapPin], ["music-2", "音樂", Music2], ["star", "星號", Star],
  ["tag", "標籤", Tag], ["target", "目標", Target], ["users", "團隊", Users],
] as const;

const objectIcons = { document: FileText, file: File, collection: Folder, view: Table2 };

function useIconImage(api: WorkspaceApi | undefined, fileId?: string, versionId?: string) {
  const [image, setImage] = useState<{ key: string; url: string }>();
  const key = fileId && versionId ? fileId + ":" + versionId : undefined;
  useEffect(() => {
    if (!api || !key || !fileId || !versionId) return;
    const controller = new AbortController();
    let url: string | undefined;
    void api.downloadFile(fileId, versionId, controller.signal).then(contents => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(contents);
      setImage({ key, url });
    }).catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, key, fileId, versionId]);
  return image && image.key === key ? image.url : undefined;
}

export function ObjectIcon({ api, kind, icon, size = 18, empty = false }: {
  api?: WorkspaceApi;
  kind?: WorkspaceObject["kind"];
  icon?: WorkspaceObject["icon"];
  size?: number;
  empty?: boolean;
}) {
  const image = useIconImage(api, icon?.kind === "image" ? icon.fileId : undefined,
    icon?.kind === "image" ? icon.versionId : undefined);
  const [broken, setBroken] = useState<string>();
  if (image && image !== broken) {
    return <img className="page-icon-image" src={image} width={size} height={size} alt="" draggable={false}
      onError={() => setBroken(image)} />;
  }
  if (icon?.kind === "emoji") {
    return <span className="page-icon-glyph" style={{ fontSize: size, width: size, height: size }}
      aria-hidden="true">{icon.value}</span>;
  }
  const custom = icon?.kind === "lucide" ? pageIcons.find(([name]) => name === icon.value)?.[2] : undefined;
  const Icon = custom ?? (empty && !icon ? Plus : objectIcons[kind ?? "document"] ?? FileText);
  return <Icon size={size} aria-hidden="true" />;
}
