import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

export const icons = {
  file:"M5 3h9l5 5v13H5z M14 3v6h5",
  sidebar: "M4 5h16v14H4z M13 5v14",
  document: "M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6",
  collection: "M3 6h7l2 2h9v11H3z",
  view: "M4 5h16v14H4z M4 10h16 M11 10v9",
  exit: "M12 5H5v14h7 M10 12h11 M17 8l4 4-4 4",
};

export function Icon({ path, size = 17 }: { path: string; size?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none"
      stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

function getViewportWidth() {
  return window.innerWidth;
}

function subscribeToViewport(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

function readLayout(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

const sidebarKey = "klac.layout.objects";
const minimumWidth = 184;
const defaultWidth = 256;

function useSidebar(narrow: boolean, viewportWidth: number) {
  const viewport = narrow ? "mobile" : "desktop";
  const max = narrow ? Math.max(minimumWidth, Math.min(390, viewportWidth - 28)) : 420;
  const [widths, setWidths] = useState(() => {
    function savedWidth(storageKey: string, limit: number) {
      const width = Number(readLayout(storageKey));
      return width >= minimumWidth && width <= limit ? width : defaultWidth;
    }
    return { desktop: savedWidth(sidebarKey, 420), mobile: savedWidth(sidebarKey + ".mobile-width", 390) };
  });
  const [expansion, setExpansion] = useState(() => ({
    desktop: readLayout(sidebarKey + ".desktop") !== "false",
    mobile: readLayout(sidebarKey + ".mobile") === "true",
  }));
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(sidebarKey, String(widths.desktop));
      localStorage.setItem(sidebarKey + ".mobile-width", String(widths.mobile));
      localStorage.setItem(sidebarKey + ".desktop", String(expansion.desktop));
      localStorage.setItem(sidebarKey + ".mobile", String(expansion.mobile));
    } catch { /* Layout settings still apply in memory. */ }
  }, [widths, expansion]);
  return {
    width: Math.min(widths[viewport], max), min: minimumWidth, max, drag,
    resize: (next: number) => {
      const width = Math.min(max, Math.max(minimumWidth, Math.round(next)));
      setWidths(current => ({ ...current, [viewport]: width }));
    },
    expanded: expansion[viewport],
    setExpanded: (expanded: boolean) => setExpansion(current => ({ ...current, [viewport]: expanded })),
  };
}

type Panel = ReturnType<typeof useSidebar>;

function ResizeHandle({ panel, id, label }: { panel: Panel; id: string; label: string }) {
  return <div className="panel-resizer" role="separator" aria-label={label}
    aria-controls={id} aria-orientation="vertical" aria-valuemin={panel.min}
    aria-valuemax={panel.max} aria-valuenow={panel.width} tabIndex={0}
    onKeyDown={event => {
      const increment = event.shiftKey ? 24 : 8;
      const sizes: Record<string, number> = {
        ArrowLeft: panel.width - increment, ArrowRight: panel.width + increment,
        Home: panel.min, End: panel.max,
      };
      const next = sizes[event.key];
      if (next === undefined) return;
      event.preventDefault();
      panel.resize(next);
    }}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      panel.drag.current = { pointer: event.pointerId, x: event.clientX, width: panel.width };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    }}
    onPointerMove={event => {
      const start = panel.drag.current;
      if (start?.pointer === event.pointerId) panel.resize(start.width + event.clientX - start.x);
    }}
    onLostPointerCapture={() => { panel.drag.current = null; }} />;
}

export function WorkspaceShell({ children, sidebar, workspaceId, leave, navigationKey }: {
  children: ReactNode;
  sidebar: ReactNode;
  workspaceId: string;
  leave: () => void;
  navigationKey: number;
}) {
  const viewportWidth = useSyncExternalStore(subscribeToViewport, getViewportWidth);
  const narrow = viewportWidth <= 720;
  const panel = useSidebar(narrow, viewportWidth);
  const previousNavigation = useRef(navigationKey);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  function toggleSidebar(expanded: boolean) {
    panel.setExpanded(expanded);
    requestAnimationFrame(() => (expanded ? closeButton : openButton).current?.focus());
  }
  if (navigationKey !== previousNavigation.current) {
    previousNavigation.current = navigationKey;
    if (narrow && panel.expanded) panel.setExpanded(false);
  }
  const style = { "--sidebar-width": `${panel.width}px` } as CSSProperties;
  return <div className="workspace-shell" data-sidebar-open={panel.expanded} style={style}>
    <aside id="workspace-sidebar" className="sidebar" aria-label="物件側欄" hidden={!panel.expanded}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || !narrow) return;
        event.preventDefault();
        toggleSidebar(false);
      }}>
      <div className="sidebar-top">
        <button ref={closeButton} className="shell-icon" type="button" aria-controls="workspace-sidebar"
          aria-expanded={true} aria-label="收合物件側欄" title="收合物件側欄"
          onClick={() => toggleSidebar(false)}><Icon path={icons.sidebar} /></button>
        <span className="brand" lang="en">Klac</span>
      </div>
      <div className="sidebar-scroll">{sidebar}</div>
      <div className="sidebar-footer">
        <span title={workspaceId}>{workspaceId}</span>
        <button className="shell-icon" type="button" aria-label="離開" title="離開" onClick={leave}><Icon path={icons.exit} /></button>
      </div>
      {panel.expanded && <ResizeHandle panel={panel} id="workspace-sidebar" label="調整物件側欄寬度" />}
    </aside>
    {!panel.expanded && <button ref={openButton} className="shell-icon sidebar-opener" type="button"
      aria-controls="workspace-sidebar" aria-expanded={false} aria-label="展開物件側欄" title="展開物件側欄"
      onClick={() => toggleSidebar(true)}><Icon path={icons.sidebar} /></button>}
    {panel.expanded && <button className="sidebar-scrim" aria-label="關閉物件側欄" type="button"
      tabIndex={-1} onClick={() => toggleSidebar(false)} />}
    <div className="workspace-content" inert={narrow && panel.expanded}>{children}</div>
  </div>;
}
