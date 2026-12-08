import { useRef, useState, type PointerEvent } from "react";
import type { WorkspaceObject } from "@klac/core";
import { Icon, icons } from "./workspace-shell";

const grip = "M9 5h.01 M15 5h.01 M9 12h.01 M15 12h.01 M9 19h.01 M15 19h.01";

function readOrder(key?: string): string[] {
  if (!key) return [];
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(ids)) return ids.filter(id => typeof id === "string");
  } catch { /* Object order is optional when browser storage is unavailable. */ }
  return [];
}

interface DropTarget {
  id: string;
  after: boolean;
}

function dropTarget(event: PointerEvent<HTMLButtonElement>): DropTarget | undefined {
  const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-sidebar-object]");
  if (!row?.dataset.sidebarObject || !event.currentTarget.closest("ul")?.contains(row)) return;
  const bounds = row.getBoundingClientRect();
  return { id: row.dataset.sidebarObject, after: event.clientY >= bounds.top + bounds.height / 2 };
}

export function ObjectLinks({ label, items, selected, open, reorderKey }: {
  label: string;
  items: WorkspaceObject[] | undefined;
  selected?: string;
  open: (item: WorkspaceObject) => void;
  reorderKey?: string;
}) {
  const key = reorderKey && "klac.object-order." + reorderKey;
  const [order, setOrder] = useState(() => readOrder(key));
  const [target, setTarget] = useState<DropTarget>();
  const [announcement, setAnnouncement] = useState("");
  const currentDrag = useRef<{ id: string; pointer: number } | null>(null);
  const priorities = new Map(order.map((id, position) => [id, position]));
  const sorted = items?.slice().sort((a, b) =>
    (priorities.get(a.id) ?? order.length) - (priorities.get(b.id) ?? order.length),
  );

  function move(source: WorkspaceObject, target: DropTarget | undefined) {
    if (!key || !target || source.id === target.id || !sorted) return;
    const ids = sorted.map(item => item.id).filter(id => id !== source.id);
    const targetIndex = ids.indexOf(target.id);
    if (targetIndex === -1) return;
    const insertAt = targetIndex + Number(target.after);
    if (insertAt === sorted.findIndex(item => item.id === source.id)) return;
    ids.splice(insertAt, 0, source.id);
    setOrder(ids);
    setAnnouncement(`已將 ${source.title} 移至第 ${insertAt + 1} 個位置。`);
    try { localStorage.setItem(key, JSON.stringify(ids)); } catch { /* In-memory ordering still applies. */ }
  }

  return <section className="sidebar-group" aria-label={label}>
    <h2>{label}</h2>
    {sorted === undefined ? <p className="sidebar-empty" role="status">載入物件中…</p> : sorted.length > 0 ? <ul>
      {sorted.map((item, index) => <li key={item.id} data-sidebar-object={item.id}
        data-drop-position={target?.id === item.id ? (target.after ? "after" : "before") : undefined}>
        <a href={`?${new URLSearchParams({ workspace: item.workspaceId, object: item.id })}`}
          aria-current={item.id === selected ? "page" : undefined}
          title={item.title}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            open(item);
          }}>
          <Icon path={icons[item.kind ?? "document"] ?? icons.document} />
          <span>{item.title}</span>
        </a>
        {key && sorted.length > 1 && <button type="button" className="object-order-handle"
          aria-label={`移動 ${item.title}`} aria-keyshortcuts="ArrowUp ArrowDown" title="拖曳或使用方向鍵調整順序"
          onKeyDown={event => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            const after = event.key === "ArrowDown";
            const neighbor = sorted[index + (after ? 1 : -1)];
            if (!neighbor) return;
            const handle = event.currentTarget;
            move(item, { id: neighbor.id, after });
            requestAnimationFrame(() => handle.focus());
          }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            currentDrag.current = { id: item.id, pointer: event.pointerId };
            event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={event => {
            const drag = currentDrag.current;
            if (drag?.pointer !== event.pointerId) return;
            const next = dropTarget(event);
            setTarget(next?.id === drag.id ? undefined : next);
          }}
          onPointerUp={event => {
            if (currentDrag.current?.pointer === event.pointerId) move(item, dropTarget(event));
          }}
          onLostPointerCapture={() => {
            currentDrag.current = null;
            setTarget(undefined);
          }}>
          <Icon path={grip} size={16} />
        </button>}
      </li>)}
    </ul> : <p className="sidebar-empty">{key ? "沒有可顯示的物件" : "尚未開啟物件"}</p>}
    {key && <p className="visually-hidden" role="status">{announcement}</p>}
  </section>;
}
