import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getNearestNodeFromDOMNode, $getNodeByKey, $getRoot, $getSelection, $isElementNode, $isRangeSelection,
  REDO_COMMAND, SKIP_SCROLL_INTO_VIEW_TAG, UNDO_COMMAND,
  type NodeKey,
} from "lexical";
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { $blockMoveParent, $blockMoveSiblings, $gutterBlock } from "./block-tools";
import "./block-selection.css";

type BlockSelection = {
  keys: readonly NodeKey[];
  selectRange: (key: NodeKey) => void;
  toggle: (key: NodeKey) => void;
  clear: () => void;
};
type Point = { x: number; y: number };
type Marquee = { left: number; top: number; width: number; height: number };
type Drag = {
  pointer: number;
  start: Point;
  point: Point;
  paneTop: number;
  hit: NodeKey | undefined;
  previous: readonly NodeKey[];
  extend: boolean;
  moved: boolean;
};

type TextDrag = {
  pointer: number;
  start: Point;
  key: NodeKey;
  selectingBlocks: boolean;
};

const Context = createContext<BlockSelection | null>(null);
const control = "button,a,input,select,textarea,summary,td,th,.body-check-checked,.body-check-unchecked,[role=button],[role=tab],[role=combobox],[role=listbox],[contenteditable=false]";
const chrome = ".body-gutter,.body-gutter-menu,.body-slash-menu";
const dragThreshold = 5;

export function useBlockSelection() {
  const selection = useContext(Context);
  if (!selection) throw new Error("Block selection requires an editor provider.");
  return selection;
}

function $selectionKey() {
  const selection = $getSelection();
  return $gutterBlock($isRangeSelection(selection) ? selection.anchor.getNode() : selection?.getNodes()[0] ?? null)?.getKey();
}

function $selectionSibling(key: NodeKey, start: NodeKey) {
  const parent = $blockMoveParent(start);
  if (!parent) return;
  let node = $getNodeByKey(key);
  while (node && node.getParent() !== parent) node = node.getParent();
  return node?.getKey();
}

function pointerPosition(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY };
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value));
}

export function BlockSelectionProvider({ children, host }: { children: ReactNode; host: HTMLElement | null }) {
  const [editor] = useLexicalComposerContext();
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [keys, setKeys] = useState<readonly NodeKey[]>([]);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const selection = useRef<readonly NodeKey[]>([]);
  const anchor = useRef<NodeKey | undefined>(undefined);
  const end = useRef<NodeKey | undefined>(undefined);
  const drag = useRef<Drag | null>(null);
  const marked = useRef(new Set<HTMLElement>());

  function blocks() {
    return editor.read("latest", () => $getRoot().getChildrenKeys());
  }

  function blockElement(key: NodeKey) {
    const element = editor.getElementByKey(key);
    return element?.closest<HTMLElement>(".body-table-scroll") ?? element;
  }

  function renderSelection(next: readonly NodeKey[]) {
    const current = new Set<HTMLElement>();
    for (const key of next) {
      const element = blockElement(key);
      if (!element) continue;
      element.setAttribute("data-block-selected", "");
      current.add(element);
    }
    for (const element of marked.current) {
      if (!current.has(element)) element.removeAttribute("data-block-selected");
    }
    marked.current = current;
    root?.toggleAttribute("data-block-selection", current.size > 0);
  }

  function apply(next: readonly NodeKey[]) {
    if (next.length !== selection.current.length || next.some((key, index) => key !== selection.current[index])) {
      selection.current = next;
      setKeys(next);
    }
    renderSelection(next);
  }

  function clear() {
    end.current = undefined;
    apply([]);
  }

  function enterMode() {
    if (!document.activeElement?.closest(".body-gutter")) host?.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
  }

  function selectRange(key: NodeKey) {
    const startKey = anchor.current ?? editor.read("latest", $selectionKey);
    const { targetKey, ordered } = editor.read("latest", () => {
      const targetKey = (startKey && $selectionSibling(key, startKey)) ?? key;
      return { targetKey, ordered: $blockMoveSiblings(targetKey) };
    });
    const target = ordered.indexOf(targetKey);
    if (target === -1) return;
    const index = startKey ? ordered.indexOf(startKey) : -1;
    const from = index < 0 ? target : index;
    anchor.current = ordered[from];
    end.current = ordered[target];
    apply(ordered.slice(Math.min(from, target), Math.max(from, target) + 1));
    enterMode();
  }

  function toggle(key: NodeKey) {
    const siblings = editor.read("latest", () => $blockMoveSiblings(key));
    if (!siblings.includes(key)) return;
    const current = new Set(selection.current.filter(candidate => siblings.includes(candidate)));
    if (!current.delete(key)) current.add(key);
    const ordered = siblings.filter(candidate => current.has(candidate));
    if (!anchor.current || !current.has(anchor.current)) anchor.current = ordered[0];
    end.current = current.has(key) ? key : ordered.at(-1);
    apply(ordered);
    enterMode();
  }

  useLayoutEffect(() => editor.registerRootListener(setRoot), [editor]);
  useLayoutEffect(() => {
    const unregister = editor.registerUpdateListener(() => {
      if (!selection.current.length) return;
      const selected = new Set(selection.current);
      const first = editor.read("latest", () => selection.current.find(key => $blockMoveParent(key)));
      apply(first ? editor.read("latest", () => $blockMoveSiblings(first)).filter(key => selected.has(key)) : []);
    });
    return () => {
      unregister();
      for (const element of marked.current) element.removeAttribute("data-block-selected");
      marked.current.clear();
      root?.removeAttribute("data-block-selection");
    };
  }, [editor, root]);

  useLayoutEffect(() => {
    if (!host || !root) return;
    const pane = host.closest("article") ?? host;
    const scrollPane = host.closest<HTMLElement>(".object-peek");
    const surface = scrollPane ?? host.closest(".workspace-content") ?? pane;
    let scrollFrame = 0;
    let touchTap: Element | null = null;
    let textDrag: TextDrag | null = null;

    function keyFromTarget(target: Element | null) {
      if (!target || !root!.contains(target)) return;
      return editor.read("latest", () => $gutterBlock($getNearestNodeFromDOMNode(target))?.getKey());
    }

    function hitTest(point: Point, target: Element | null) {
      const inside = keyFromTarget(target);
      if (inside) return inside;
      return blocks().find(key => {
        const box = blockElement(key)?.getBoundingClientRect();
        return box && point.y >= box.top && point.y <= box.bottom;
      });
    }

    function pointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element) || !event.isPrimary || event.button !== 0 || editor.isComposing() || drag.current) return;
      touchTap = null;
      textDrag = null;
      if (host!.contains(target) && target.closest(chrome)) return;
      const point = pointerPosition(event);
      const bounds = root!.getBoundingClientRect();
      const paneBounds = pane.getBoundingClientRect();
      const surfaceBounds = surface.getBoundingClientRect();
      if ((pane.contains(target) || target === surface) && point.x >= surfaceBounds.left && point.x <= surfaceBounds.right &&
          point.y >= bounds.top && point.y <= bounds.bottom && !target.closest(control)) {
        const hit = hitTest(point, target);
        if (event.pointerType === "touch" && hit && root!.contains(target) && selection.current.length) {
          touchTap = target;
          return;
        }
        if (event.shiftKey && hit && selection.current.length) {
          event.preventDefault();
          selectRange(hit);
          return;
        }

        const block = hit && blockElement(hit);
        const box = block ? block.getBoundingClientRect() : bounds;
        const margin = (target === root || !root!.contains(target) || target.matches(".body-column,.body-column-list")) &&
          (point.x < box.left || point.x > box.right);
        if (margin && event.pointerType !== "touch" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          drag.current = {
            pointer: event.pointerId,
            start: point,
            point,
            paneTop: paneBounds.top,
            hit,
            previous: selection.current,
            extend: event.shiftKey,
            moved: false,
          };
          enterMode();
          host!.setPointerCapture(event.pointerId);
          return;
        }
        const blockKey = keyFromTarget(target);
        if (blockKey) {
          anchor.current = blockKey;
          if (event.pointerType === "mouse" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
            textDrag = { pointer: event.pointerId, start: point, key: blockKey, selectingBlocks: false };
          }
        }
      }
      clear();
    }

    function viewportBounds() {
      const bounds = surface.getBoundingClientRect();
      const visual = window.visualViewport;
      return {
        top: Math.max(visual?.offsetTop ?? 0, scrollPane ? bounds.top : 0),
        bottom: Math.min((visual?.offsetTop ?? 0) + (visual?.height ?? window.innerHeight), scrollPane ? bounds.bottom : Infinity),
        left: Math.max(visual?.offsetLeft ?? 0, bounds.left),
        right: Math.min((visual?.offsetLeft ?? 0) + (visual?.width ?? window.innerWidth), bounds.right),
      };
    }

    function updateMarquee(active: Drag) {
      const paneBounds = pane.getBoundingClientRect();
      const rootBounds = root!.getBoundingClientRect();
      const startY = active.start.y + paneBounds.top - active.paneTop;
      const viewport = viewportBounds();
      const left = clamp(Math.min(active.start.x, active.point.x), viewport.left, viewport.right);
      const right = clamp(Math.max(active.start.x, active.point.x), viewport.left, viewport.right);
      const top = Math.min(startY, active.point.y);
      const bottom = Math.max(startY, active.point.y);
      const displayedTop = clamp(top, viewport.top, viewport.bottom);
      const displayedBottom = clamp(bottom, viewport.top, viewport.bottom);
      setMarquee({ left, top: displayedTop, width: right - left, height: displayedBottom - displayedTop });
      const marginRange = right <= rootBounds.left || left >= rootBounds.right || right - left < dragThreshold;
      const hit = active.hit;
      const siblings = hit ? editor.read("latest", () => $blockMoveSiblings(hit)) : blocks();
      const next = siblings.filter(key => {
        const box = blockElement(key)?.getBoundingClientRect();
        return box && (marginRange || (left < box.right && right > box.left)) && top < box.bottom && bottom > box.top;
      });
      apply(next);
    }

    function autoScroll() {
      const active = drag.current;
      if (!active?.moved) return;
      const { top, bottom } = viewportBounds();
      const edge = 42;
      const step = active.point.y < top + edge ? active.point.y - (top + edge)
        : active.point.y > bottom - edge ? active.point.y - (bottom - edge) : 0;
      if (step) {
        const before = pane.getBoundingClientRect().top;
        (scrollPane ?? window).scrollBy({ top: clamp(Math.round(step / 4), -24, 24), behavior: "instant" });
        if (pane.getBoundingClientRect().top !== before) updateMarquee(active);
      }
      scrollFrame = requestAnimationFrame(autoScroll);
    }

    function pointerMove(event: PointerEvent) {
      const active = drag.current;
      if (!active || active.pointer !== event.pointerId) return;
      active.point = pointerPosition(event);
      if (!active.moved) {
        if (Math.hypot(event.clientX - active.start.x, event.clientY - active.start.y) < dragThreshold) return;
        active.moved = true;
        scrollFrame = requestAnimationFrame(autoScroll);
      }
      updateMarquee(active);
    }

    function textPointerMove(event: PointerEvent) {
      const active = textDrag;
      if (!active || active.pointer !== event.pointerId || !event.buttons || editor.isComposing()) return;
      if (Math.hypot(event.clientX - active.start.x, event.clientY - active.start.y) < dragThreshold) return;
      const hit = keyFromTarget(document.elementFromPoint(event.clientX, event.clientY));
      const targetKey = hit ? editor.read("latest", () => $selectionSibling(hit, active.key)) : undefined;
      if (!targetKey || (targetKey === active.key && !active.selectingBlocks)) return;
      active.selectingBlocks = true;
      anchor.current = active.key;
      selectRange(targetKey);
      event.preventDefault();
    }

    function suppressNativeRange() {
      const native = window.getSelection();
      if (selection.current.length && native && !native.isCollapsed && native.anchorNode && root!.contains(native.anchorNode)) {
        native.removeAllRanges();
      }
    }

    function finish(commit: boolean) {
      const active = drag.current;
      if (!active) return;
      drag.current = null;
      cancelAnimationFrame(scrollFrame);
      if (host!.hasPointerCapture(active.pointer)) host!.releasePointerCapture(active.pointer);
      setMarquee(null);
      if (!commit) {
        apply(active.previous);
        return;
      }
      if (active.moved) {
        const forward = active.point.y >= active.start.y + pane.getBoundingClientRect().top - active.paneTop;
        anchor.current = forward ? selection.current[0] : selection.current.at(-1);
        end.current = forward ? selection.current.at(-1) : selection.current[0];
      } else if (active.extend && active.hit) {
        selectRange(active.hit);
      } else {
        anchor.current = active.hit;
        clear();
      }
    }

    function pointerUp(event: PointerEvent) {
      if (drag.current?.pointer !== event.pointerId) return;
      pointerMove(event);
      finish(true);
    }

    function textMouseUp(event: MouseEvent) {
      if (event.button !== 0) return;
      if (textDrag?.selectingBlocks) {
        event.preventDefault();
        suppressNativeRange();
      }
      textDrag = null;
    }

    function pointerCancel(event: PointerEvent) {
      if (event.type === "pointercancel") touchTap = null;
      if (textDrag?.pointer === event.pointerId) textDrag = null;
      if (drag.current?.pointer === event.pointerId) finish(false);
    }

    function touchMouseDown(event: MouseEvent) {
      if (touchTap && event.target instanceof Node && touchTap.contains(event.target)) event.preventDefault();
    }

    function touchClick(event: MouseEvent) {
      const target = touchTap;
      touchTap = null;
      if (!target || !(event.target instanceof Node) || !target.contains(event.target)) return;
      const hit = hitTest({ x: event.clientX, y: event.clientY }, target);
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      toggle(hit);
    }

    function keyDown(event: KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof Element) || event.isComposing || editor.isComposing() || event.defaultPrevented ||
          target.closest(".body-gutter-menu") || root!.hasAttribute("aria-activedescendant")) return;
      const selected = selection.current;
      const editing = target === root;
      const gutterFocused = Boolean(target.closest(".body-gutter"));
      if (!editing && target !== host && !gutterFocused) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "z" &&
          (selected.length || gutterFocused || target === host)) {
        event.preventDefault();
        event.stopPropagation();
        editor.dispatchCommand(event.shiftKey ? REDO_COMMAND : UNDO_COMMAND, undefined);
      } else if (event.key === "Escape" && (drag.current || selected.length || editing)) {
        if (drag.current) finish(false);
        else if (selected.length) {
          const key = end.current ?? selected[0];
          clear();
          root!.focus({ preventScroll: true });
          editor.update(() => {
            const block = $getNodeByKey(key);
            if ($isElementNode(block)) block.selectStart();
            else if (block) {
              const index = block.getIndexWithinParent();
              block.getParent()?.select(index, index);
            }
          }, { tag: SKIP_SCROLL_INTO_VIEW_TAG });
        } else {
          const key = editor.read("latest", $selectionKey);
          if (!key) return;
          anchor.current = key;
          end.current = key;
          apply([key]);
          enterMode();
        }
        event.preventDefault();
        event.stopPropagation();
      } else if (event.shiftKey && selected.length && !gutterFocused &&
          (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        const current = end.current ?? selected[selected.length - 1];
        const ordered = editor.read("latest", () => $blockMoveSiblings(current));
        const from = Math.max(0, ordered.indexOf(current));
        const to = ordered[from + (event.key === "ArrowDown" ? 1 : -1)];
        if (to) selectRange(to);
        event.preventDefault();
        event.stopPropagation();
      }
    }

    function blurWindow() {
      textDrag = null;
      finish(false);
    }

    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("pointermove", textPointerMove);
    document.addEventListener("pointerup", pointerUp);
    document.addEventListener("pointercancel", pointerCancel);
    document.addEventListener("mouseup", textMouseUp, true);
    document.addEventListener("selectionchange", suppressNativeRange);
    host.addEventListener("pointermove", pointerMove);
    host.addEventListener("lostpointercapture", pointerCancel);
    host.addEventListener("mousedown", touchMouseDown, true);
    host.addEventListener("click", touchClick, true);
    host.addEventListener("keydown", keyDown, true);
    window.addEventListener("blur", blurWindow);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("pointermove", textPointerMove);
      document.removeEventListener("pointerup", pointerUp);
      document.removeEventListener("pointercancel", pointerCancel);
      document.removeEventListener("mouseup", textMouseUp, true);
      document.removeEventListener("selectionchange", suppressNativeRange);
      host.removeEventListener("pointermove", pointerMove);
      host.removeEventListener("lostpointercapture", pointerCancel);
      host.removeEventListener("mousedown", touchMouseDown, true);
      host.removeEventListener("click", touchClick, true);
      host.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("blur", blurWindow);
      cancelAnimationFrame(scrollFrame);
    };
  }, [editor, host, root]);

  return <Context.Provider value={{ keys, selectRange, toggle, clear }}>
    {children}
    {marquee && createPortal(<div className="body-block-marquee" data-block-marquee aria-hidden="true" style={marquee} />, document.body)}
    {keys.length > 0 && !marquee && (
      <span className="visually-hidden" role="status">已選取 {keys.length} 個區塊</span>
    )}
  </Context.Provider>;
}
