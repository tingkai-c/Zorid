import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Session, WorkspaceObject } from "@zorid/core";
import { sessionActor } from "./workspace-session";

interface TabEntry {
  id: string;
  href: string;
  title?: string;
  appearance?: Pick<WorkspaceObject, "kind" | "icon" | "version">;
  scroll: number;
  file?: { versionId?: string; page?: number };
}
interface WorkspaceTab {
  id: string;
  entries: TabEntry[];
  index: number;
}
interface TabState {
  active: string;
  tabs: WorkspaceTab[];
}

export const TabFilePosition = createContext<{
  current: TabEntry["file"];
  save: (position: NonNullable<TabEntry["file"]>) => void;
} | null>(null);

const maxHistory = 40;
const entryOf = (tab: WorkspaceTab) => tab.entries[tab.index];
const activeTab = (model: TabState) => model.tabs.find(tab => tab.id === model.active)!;
const newEntry = (href: string): TabEntry => ({ id: crypto.randomUUID(), href, scroll: 0 });
const newTab = (href: string): WorkspaceTab => ({ id: crypto.randomUUID(), entries: [newEntry(href)], index: 0 });
const workspaceHref = (workspaceId: string) => "?" + new URLSearchParams({ workspace: workspaceId });
const storageKey = (actor: string | undefined, workspace: string) => "zorid.tabs." + JSON.stringify([actor, workspace]);

export function clearTokenTabs(session: Session) {
  if (!sessionActor(session)) {
    try { sessionStorage.removeItem(storageKey(undefined, session.workspaceId)); } catch { /* Optional storage. */ }
  }
}

function locationOf(href: string, workspace: string) {
  const base = new URL(window.location.href);
  const url = new URL(href, base);
  return url.protocol === base.protocol && url.host === base.host && url.pathname === base.pathname &&
    (url.searchParams.get("workspace") ?? workspace) === workspace ? url.search : undefined;
}

function readTabs(storage: Storage, key: string, workspace: string): TabState {
  const href = locationOf(location.href, workspace) || workspaceHref(workspace);
  try {
    const saved = JSON.parse(storage.getItem(key) ?? "null") as TabState | null;
    if (saved?.tabs?.length && saved.tabs.some(tab => tab.id === saved.active) &&
      saved.tabs.every(tab => Number.isInteger(tab.index) && tab.entries?.[tab.index] &&
        tab.entries.every(entry => typeof entry.id === "string" && typeof entry.href === "string" &&
          Number.isFinite(entry.scroll) && locationOf(entry.href, workspace) === entry.href))) {
      const active = activeTab(saved);
      const explicit = href !== workspaceHref(workspace);
      if (explicit && entryOf(active).href !== href) {
        const existing = saved.tabs.find(tab => entryOf(tab).href === href);
        if (existing) return { ...saved, active: existing.id };
        const tab = newTab(href);
        return { active: tab.id, tabs: [...saved.tabs, tab] };
      }
      return saved;
    }
  } catch { /* Keep navigation available when storage is disabled or invalid. */ }
  const tab = newTab(href);
  return { active: tab.id, tabs: [tab] };
}

export function useWorkspaceTabs(session: Session) {
  const actor = sessionActor(session);
  const key = storageKey(actor, session.workspaceId);
  const storage = actor ? localStorage : sessionStorage;
  const workspace = session.workspaceId;
  const [state, setState] = useState(() => readTabs(storage, key, workspace));
  const stateRef = useRef(state);
  const historyStates = useRef(new Map<string, Record<string, unknown>>());
  const pendingScroll = useRef(entryOf(activeTab(state)).scroll);
  const scrollStop = useRef<(() => void) | undefined>(undefined);
  const [searchRequest, requestSearch] = useState(0);

  function persist(model: TabState) {
    try { storage.setItem(key, JSON.stringify(model)); } catch { /* Keep the current tabs in memory. */ }
  }

  function write(next: TabState) {
    stateRef.current = next;
    setState(next);
    persist(next);
  }

  function savePosition(saveHistory = true) {
    const entry = entryOf(activeTab(stateRef.current));
    entry.scroll = Math.max(0, pendingScroll.current || window.scrollY);
    if (saveHistory && history.state?.zoridTab === entry.id) {
      historyStates.current.set(entry.id, history.state);
    }
  }

  function updateLocation(entry: TabEntry, action: "push" | "replace", browserState?: Record<string, unknown>) {
    const nextState = { ...historyStates.current.get(entry.id), ...browserState, zoridTab: entry.id };
    if (action === "push") history.pushState(nextState, "", entry.href);
    else history.replaceState(nextState, "", entry.href);
  }

  function activate(next: TabState, action: "push" | "replace", restore: boolean, browserState?: Record<string, unknown>) {
    const entry = entryOf(activeTab(next));
    scrollStop.current?.();
    pendingScroll.current = entry.scroll;
    window.scrollTo({ top: 0, behavior: "instant" });
    write(next);
    updateLocation(entry, action, browserState);
    if (restore) window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }

  function navigate(href: string, restore = true, browserState?: Record<string, unknown>, another = false) {
    const url = locationOf(href, workspace);
    if (!url) return;
    const model = stateRef.current;
    const current = activeTab(model);
    if (another) {
      if (entryOf(current).href === url) return;
      const existing = model.tabs.find(tab => entryOf(tab).href === url);
      if (existing) {
        switchTo(existing.id);
        return;
      }
      savePosition();
      const tab = newTab(url);
      activate({ active: tab.id, tabs: [...model.tabs, tab] }, "push", restore, browserState);
    } else if (entryOf(current).href !== url) {
      savePosition();
      const entries = [...current.entries.slice(0, current.index + 1), newEntry(url)].slice(-maxHistory);
      const tab = { ...current, entries, index: entries.length - 1 };
      activate({ ...model, tabs: model.tabs.map(candidate => candidate.id === tab.id ? tab : candidate) },
        "push", restore, browserState);
    }
  }

  function switchTo(id: string) {
    const model = stateRef.current;
    if (model.active === id || !model.tabs.some(tab => tab.id === id)) return;
    savePosition();
    activate({ ...model, active: id }, "push", true);
  }

  function add() {
    const model = stateRef.current;
    savePosition();
    const tab = newTab(workspaceHref(workspace));
    activate({ active: tab.id, tabs: [...model.tabs, tab] }, "push", true);
    requestSearch(count => count + 1);
  }

  function close(id: string) {
    const model = stateRef.current;
    const index = model.tabs.findIndex(tab => tab.id === id);
    if (index === -1) return;
    const tabs = model.tabs.filter(tab => tab.id !== id);
    if (model.active !== id) {
      write({ ...model, tabs });
      return;
    }
    const next = tabs[index] ?? tabs[index - 1] ?? newTab(workspaceHref(workspace));
    activate({ active: next.id, tabs: tabs.length ? tabs : [next] }, "replace", true);
  }

  function travel(delta: -1 | 1) {
    const model = stateRef.current;
    const tab = activeTab(model);
    const index = tab.index + delta;
    if (!tab.entries[index]) return;
    savePosition();
    activate({ ...model, tabs: model.tabs.map(candidate => candidate.id === tab.id ? { ...tab, index } : candidate) },
      "push", true);
  }

  function reorder(source: string, target: string, after: boolean) {
    if (source === target) return;
    const model = stateRef.current;
    const tab = model.tabs.find(tab => tab.id === source);
    const tabs = model.tabs.filter(tab => tab.id !== source);
    const index = tabs.findIndex(tab => tab.id === target);
    if (!tab || index === -1) return;
    tabs.splice(index + Number(after), 0, tab);
    write({ ...model, tabs });
  }

  useLayoutEffect(() => {
    const entry = entryOf(activeTab(stateRef.current));
    updateLocation(entry, "replace", history.state?.zoridTab === entry.id ? history.state : undefined);
    const original = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const desktop = (window as Window & {
      zoridDesktop?: { setWorkspaceTabsActive(active: boolean): void };
    }).zoridDesktop;
    desktop?.setWorkspaceTabsActive(true);
    return () => {
      history.scrollRestoration = original;
      desktop?.setWorkspaceTabsActive(false);
    };
  }, []);

  useEffect(() => {
    function pop(event: PopStateEvent) {
      const url = locationOf(location.href, workspace);
      if (!url) return;
      const model = stateRef.current;
      const current = activeTab(model);
      const currentEntry = entryOf(current);
      if (event.state?.zoridTab === currentEntry.id && url === currentEntry.href) return;
      savePosition(false);
      const tab = model.tabs.find(candidate => candidate.entries.some(entry => entry.id === event.state?.zoridTab && entry.href === url));
      if (tab) {
        const index = tab.entries.findIndex(entry => entry.id === event.state.zoridTab);
        activate({ active: tab.id, tabs: model.tabs.map(candidate => candidate.id === tab.id ? { ...tab, index } : candidate) },
          "replace", false, event.state);
      } else if (currentEntry.href !== url) {
        const entries = [...current.entries.slice(0, current.index + 1), newEntry(url)].slice(-maxHistory);
        activate({ ...model, tabs: model.tabs.map(candidate => candidate.id === current.id
          ? { ...current, entries, index: entries.length - 1 } : candidate) }, "replace", false, event.state);
      }
    }
    function openLink(event: MouseEvent) {
      const middle = event.type === "auxclick" && event.button === 1;
      if ((!middle && !(event.button === 0 && (event.metaKey || event.ctrlKey))) || event.shiftKey ||
          event.altKey || event.defaultPrevented || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || link.download || !link.closest(".workspace-shell, .command-dialog, .object-peek")) return;
      const href = locationOf(link.href, workspace);
      if (!href || !new URLSearchParams(href).has("object")) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(href, true, undefined, true);
    }
    function shortcuts(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const primary = event.metaKey || event.ctrlKey;
      const model = stateRef.current;
      const index = model.tabs.findIndex(tab => tab.id === model.active);
      const keyboard = event.key.toLowerCase();
      if (primary && !event.altKey && !event.shiftKey && keyboard === "t") add();
      else if (primary && !event.altKey && !event.shiftKey && keyboard === "w") close(model.active);
      else if (event.ctrlKey && !event.altKey && event.key === "Tab") {
        switchTo(model.tabs[(index + (event.shiftKey ? -1 : 1) + model.tabs.length) % model.tabs.length].id);
      } else if (event.metaKey && event.shiftKey && !event.altKey && ["BracketLeft", "BracketRight"].includes(event.code)) {
        const step = event.code === "BracketLeft" ? -1 : 1;
        switchTo(model.tabs[(index + step + model.tabs.length) % model.tabs.length].id);
      } else if (event.altKey && !primary && !event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        travel(event.key === "ArrowLeft" ? -1 : 1);
      } else return;
      event.preventDefault();
    }
    function leaving() {
      savePosition();
      persist(stateRef.current);
    }
    window.addEventListener("popstate", pop, true);
    window.addEventListener("click", openLink, true);
    window.addEventListener("auxclick", openLink, true);
    window.addEventListener("keydown", shortcuts);
    window.addEventListener("pagehide", leaving);
    return () => {
      window.removeEventListener("popstate", pop, true);
      window.removeEventListener("click", openLink, true);
      window.removeEventListener("auxclick", openLink, true);
      window.removeEventListener("keydown", shortcuts);
      window.removeEventListener("pagehide", leaving);
      scrollStop.current?.();
    };
  }, [key, workspace]);

  const tab = activeTab(state);
  const entry = entryOf(tab);

  function restoreScroll(host: HTMLElement) {
    const y = pendingScroll.current;
    scrollStop.current?.();
    if (!y) {
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    const observer = new ResizeObserver(restore);
    const timeout = window.setTimeout(stop, 4000);
    function stop() {
      observer.disconnect();
      window.clearTimeout(timeout);
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
      pendingScroll.current = 0;
      scrollStop.current = undefined;
    }
    function restore() {
      window.scrollTo({ top: y, behavior: "instant" });
      if (window.scrollY >= y - 1) stop();
    }
    scrollStop.current = stop;
    observer.observe(host);
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    restore();
  }

  function setTitle(title: string, href: string) {
    const current = entryOf(activeTab(stateRef.current));
    if (current.href !== href || current.title === title) return;
    current.title = title;
    write({ ...stateRef.current });
  }

  function setObjectAppearance({ id, kind, icon, version }: WorkspaceObject) {
    const model = stateRef.current;
    let changed = false;
    for (const tab of model.tabs) {
      for (const entry of tab.entries) {
        if (new URLSearchParams(entry.href).get("object") !== id ||
          (entry.appearance && entry.appearance.version >= version)) continue;
        entry.appearance = { kind, icon, version };
        changed = true;
      }
    }
    if (changed) write({ ...model });
  }

  return {
    tab, entry, searchRequest, switchTo, add, close, reorder, navigate, travel, restoreScroll, setTitle, setObjectAppearance,
    tabs: state.tabs.map(candidate => {
      const { id: entryId, title, href, appearance } = entryOf(candidate);
      return { id: candidate.id, entryId, title, href, appearance };
    }),
    filePosition: {
      current: entry.file,
      save: (position: NonNullable<TabEntry["file"]>) => {
        entry.file = { ...entry.file, ...position };
        persist(stateRef.current);
      },
    },
  };
}
