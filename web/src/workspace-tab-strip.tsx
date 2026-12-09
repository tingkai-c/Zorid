import { ArrowLeft, ArrowRight, LayoutGrid, Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { WorkspaceApi } from "@zorid/core";
import { ObjectIcon } from "./object-icon";
import { Button } from "./ui/button";
import type { useWorkspaceTabs } from "./workspace-tabs";
import "./workspace-tabs.css";

type Tabs = ReturnType<typeof useWorkspaceTabs>;
export const workspaceTabPanelId = "workspace-tab-panel";
export const workspaceTabId = (id: string) => "workspace-tab-" + id;

function tabTitle(tab: Tabs["tabs"][number], labels: Record<string, string>) {
  const route = new URLSearchParams(tab.href);
  return tab.title || (route.has("object") ? "物件" : labels[route.get("section") ?? "browse"] ?? "新增分頁");
}

export function WorkspaceTabStrip({ api, model, labels }: { api: WorkspaceApi; model: Tabs; labels: Record<string, string> }) {
  const drag = useRef<string | undefined>(undefined);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const active = model.tab.id;
  useEffect(() => {
    buttons.current.get(active)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  return <header className="workspace-tab-bar">
    <div className="workspace-tab-history">
      <Button variant="ghost" iconOnly aria-label="分頁上一頁" title="分頁上一頁（Alt + ←）"
        disabled={model.tab.index === 0} onClick={() => model.travel(-1)}><ArrowLeft size={16} /></Button>
      <Button variant="ghost" iconOnly aria-label="分頁下一頁" title="分頁下一頁（Alt + →）"
        disabled={model.tab.index + 1 === model.tab.entries.length} onClick={() => model.travel(1)}><ArrowRight size={16} /></Button>
    </div>
    <div className="workspace-tab-list" role="tablist" aria-label="工作空間分頁">
      {model.tabs.map((tab, index) => {
        const title = tabTitle(tab, labels);
        return <div key={tab.id} className="workspace-tab" data-active={tab.id === active} role="presentation"
          draggable={model.tabs.length > 1}
          onDragStart={event => {
            drag.current = tab.id;
            event.dataTransfer.setData("text/plain", "");
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => { drag.current = undefined; }}
          onDragOver={event => {
            if (drag.current && drag.current !== tab.id) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }
          }}
          onDrop={event => {
            const source = drag.current;
            if (!source) return;
            event.preventDefault();
            drag.current = undefined;
            const bounds = event.currentTarget.getBoundingClientRect();
            model.reorder(source, tab.id, event.clientX >= bounds.left + bounds.width / 2);
          }}
          onAuxClick={event => {
            if (event.button !== 1) return;
            event.preventDefault();
            model.close(tab.id);
          }}>
          <Button ref={button => {
            if (button) buttons.current.set(tab.id, button);
            else buttons.current.delete(tab.id);
          }} id={workspaceTabId(tab.id)} className="workspace-tab-button" variant="ghost" role="tab"
            aria-selected={tab.id === active} aria-controls={workspaceTabPanelId} tabIndex={tab.id === active ? 0 : -1}
            title={title} onClick={() => model.switchTo(tab.id)}
            onKeyDown={event => {
              if (event.key === "Delete") {
                event.preventDefault();
                model.close(tab.id);
                requestAnimationFrame(() => [...buttons.current.values()].find(button => button.tabIndex === 0)?.focus());
                return;
              }
              const count = model.tabs.length;
              const keys = { ArrowLeft: (index - 1 + count) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 };
              const at = keys[event.key as keyof typeof keys];
              if (at === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
              const next = model.tabs[at];
              event.preventDefault();
              if (event.shiftKey) model.reorder(tab.id, next.id, at > index);
              else model.switchTo(next.id);
              requestAnimationFrame(() => buttons.current.get(event.shiftKey ? tab.id : next.id)?.focus());
            }}>
            {new URLSearchParams(tab.href).has("object")
              ? <ObjectIcon api={api} kind={tab.appearance?.kind} icon={tab.appearance?.icon} size={14} />
              : <LayoutGrid size={14} aria-hidden="true" />}<span>{title}</span>
          </Button>
          <Button variant="ghost" iconOnly className="workspace-tab-close" tabIndex={tab.id === active ? 0 : -1}
            aria-label={`關閉分頁：${title}`} title={`關閉分頁：${title}`} onClick={() => model.close(tab.id)}>
            <X size={14} aria-hidden="true" />
          </Button>
        </div>;
      })}
    </div>
    <Button className="workspace-tab-add" variant="ghost" iconOnly aria-label="新增分頁" title="新增分頁"
      aria-keyshortcuts="Control+T Meta+T" onClick={model.add}><Plus size={18} aria-hidden="true" /></Button>
  </header>;
}
