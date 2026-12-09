import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getNearestNodeFromDOMNode, $isRootNode, type NodeKey,
} from "lexical";
import {
  ArrowDown, ArrowUp, ClipboardPaste, Copy, Files, Fingerprint, GripVertical,
  IndentDecrease, IndentIncrease, Link2, Plus, Redo2, Search, SquareCheck, Table2, Trash2, Undo2,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent,
} from "react";
import { Button } from "../ui/button";
import { useBlockSelection } from "./block-selection";
import { $blockDropPlan, $blockMoveParent, $gutterBlock, tableActions, useBodyBlockTools, type BlockDrop } from "./block-tools";
import { bodyBlockOptions, matchesBlockOption } from "./slash-menu";

type Menu = { kind: "insert" | "actions"; key: NodeKey; returnTo: "editor" | "gutter"; above?: boolean };
type Position = {
  top: number;
  offset: number;
  above: boolean;
  available: number;
  side?: { left: number; top: number; height: number };
};
type Drop = { target: BlockDrop; top: number; left: number; width: number; height: number };
type Drag = { key: NodeKey; targets: readonly NodeKey[]; pointer: number; x: number; y: number; moved: boolean };
type Option = {
  label: string;
  keywords: string;
  Icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  focusEditor?: boolean;
};

const menuWidth = 250;
const menuGap = 8;

function scrollContainer(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

export function BodyBlockGutter() {
  const [editor] = useLexicalComposerContext();
  const tools = useBodyBlockTools();
  const selection = useBlockSelection();
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [hovered, setHovered] = useState<NodeKey | null>(null);
  const pointerSource = useRef<NodeKey | undefined>(undefined);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [dragging, setDragging] = useState(false);
  const [gripActive, setGripActive] = useState(false);
  const drag = useRef<Drag | null>(null);
  const scrollFrame = useRef(0);
  const scrollTarget = useRef<HTMLElement | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const suppressClick = useRef(false);
  const gutter = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const selected = tools.activeBlock;
  const menuKind = menu?.kind;
  const visibleHover = hovered && editor.getElementByKey(hovered) ? hovered : null;
  const key = menu?.key ?? (dragging ? drag.current?.key : null) ?? visibleHover ?? selected;

  useEffect(() => editor.registerRootListener(setRoot), [editor]);

  useEffect(() => {
    if (!root) return;

    function track(event: globalThis.PointerEvent) {
      if (drag.current || menu || !(event.target instanceof HTMLElement)) return;
      const node = event.target;
      const block = editor.read("latest", () => {
        const nearest = $getNearestNodeFromDOMNode(node);
        pointerSource.current = nearest?.getKey();
        return $gutterBlock(nearest)?.getKey();
      });
      if (block) setHovered(block);
    }

    function keyDown(event: globalThis.KeyboardEvent) {
      if (event.isComposing || editor.isComposing() ||
          ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      setHovered(null);
      if (event.shiftKey && event.key === "F10" && selected) {
        event.preventDefault();
        event.stopPropagation();
        setMenu({ kind: "actions", key: selected, returnTo: "editor" });
      }
    }

    root.addEventListener("pointermove", track);
    root.addEventListener("pointerdown", track);
    root.addEventListener("keydown", keyDown, true);
    return () => {
      root.removeEventListener("pointermove", track);
      root.removeEventListener("pointerdown", track);
      root.removeEventListener("keydown", keyDown, true);
    };
  }, [editor, menu, root, selected]);

  useLayoutEffect(() => {
    if (!root || !key) {
      setPosition(null);
      return;
    }
    const editorRoot = root;
    const targetKey = key;
    const host = editorRoot.parentElement;
    if (!host) return;
    const container = host;
    const scrolling = scrollContainer(editorRoot);

    function place() {
      const block = editor.getElementByKey(targetKey);
      if (!block) {
        setPosition(null);
        setMenu(current => current?.key === targetKey ? null : current);
        return;
      }
      const rect = block.getBoundingClientRect();
      const hostRect = container.getBoundingClientRect();
      const top = rect.top - hostRect.top;
      const offset = rect.left - editorRoot.getBoundingClientRect().left;
      const height = window.visualViewport?.height ?? window.innerHeight;
      const viewportY = window.visualViewport?.offsetTop ?? 0;
      const visible = scrolling?.getBoundingClientRect();
      const viewportTop = Math.max(viewportY, visible?.top ?? viewportY);
      const viewportBottom = Math.min(viewportY + height, visible?.bottom ?? viewportY + height);
      const below = viewportBottom - rect.top - 44;
      const above = below < 220 && rect.top - viewportTop > below;
      const available = Math.max(116, (above ? rect.top - viewportTop : below) - 10);

      let side: Position["side"];
      const gutterWidth = gutter.current?.offsetWidth;
      if (menuKind === "actions" && gutterWidth && window.matchMedia("(min-width: 721px) and (pointer: fine)").matches) {
        const visibleLeft = Math.max(window.visualViewport?.offsetLeft ?? 0, visible?.left ?? 0);
        const left = rect.left - gutterWidth - 3 - menuGap - menuWidth;
        const menuHeight = Math.min(420, viewportBottom - viewportTop - 2 * menuGap);
        if (left >= visibleLeft + menuGap && menuHeight >= 116) {
          const menuTop = Math.max(viewportTop + menuGap, Math.min(rect.top, viewportBottom - menuHeight - menuGap));
          side = { left: left - hostRect.left, top: menuTop - hostRect.top, height: menuHeight };
        }
      }
      setPosition(old => old?.top === top && old.offset === offset && old.above === above && old.available === available
        && old.side?.left === side?.left && old.side?.top === side?.top && old.side?.height === side?.height
        ? old : { top, offset, above, available, side });
    }

    place();
    const observer = new ResizeObserver(place);
    observer.observe(editorRoot);
    const block = editor.getElementByKey(targetKey);
    if (block) observer.observe(block);
    const unregister = editor.registerUpdateListener(place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      unregister();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [editor, key, menuKind, root]);

  useLayoutEffect(() => {
    if (!key || !(menu || gripActive || dragging)) return;
    let highlighted: HTMLElement | null = null;
    function highlight() {
      const next = key ? editor.getElementByKey(key) : null;
      if (next === highlighted) return;
      highlighted?.removeAttribute("data-block-chrome-active");
      next?.setAttribute("data-block-chrome-active", "");
      highlighted = next;
    }
    highlight();
    const unregister = editor.registerUpdateListener(highlight);
    return () => {
      unregister();
      highlighted?.removeAttribute("data-block-chrome-active");
    };
  }, [dragging, editor, gripActive, key, menu]);

  useEffect(() => {
    if (!menu) return;
    function outside(event: globalThis.PointerEvent) {
      const target = event.target;
      if (target instanceof Node && !gutter.current?.contains(target) && !popover.current?.contains(target)) {
        setMenu(null);
      }
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);

  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

  useEffect(() => {
    if (!dragging) return;
    function cancel(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      suppressClick.current = true;
      cancelAnimationFrame(scrollFrame.current);
      setDragging(false);
      setDrop(null);
    }
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [dragging]);

  function close(restoreFocus: boolean) {
    if (restoreFocus && menu) {
      if (menu.returnTo === "editor") editor.focus();
      else (menu.kind === "insert" ? plus : grip).current?.focus({ preventScroll: true });
    }
    setMenu(null);
  }

  function open(kind: Menu["kind"], above = false) {
    if (!key || editor.isComposing()) return;
    if (menu?.kind === kind) close(true);
    else setMenu({ kind, key, returnTo: "gutter", above });
  }

  function dropAt(current: Drag, x: number, y: number): Drop | null {
    const editorRoot = root;
    const container = editorRoot?.parentElement;
    if (!editorRoot || !container) return null;
    const host = container.getBoundingClientRect();
    const rootRect = editorRoot.getBoundingClientRect();

    return editor.read("latest", () => {
      function keyOf(element: Element) {
        return $getNearestNodeFromDOMNode(element)?.getKey();
      }

      function describe(element: Element, target: BlockDrop): Drop | null {
        if (!$blockDropPlan(current.targets, target)) return null;
        const rect = element.getBoundingClientRect();
        if ("side" in target) {
          const edge = target.side === "left" ? rect.left - 4 : rect.right + 2;
          return { target, top: rect.top - host.top, left: edge - host.left, width: 2, height: rect.height };
        }
        const edge = target.before ? rect.top - 3 : rect.bottom + 3;
        return { target, top: edge - host.top, left: rect.left - host.left, width: rect.width, height: 2 };
      }

      function nearestBlock(container: HTMLElement) {
        let nearest: Element | undefined;
        let distance = Infinity;
        for (const child of container.children) {
          if (!keyOf(child)) continue;
          const rect = child.getBoundingClientRect();
          const nextDistance = Math.max(0, rect.top - y, y - rect.bottom);
          if (nextDistance < distance) {
            nearest = child;
            distance = nextDistance;
          }
        }
        return nearest;
      }

      function sideAt(rect: DOMRect): "left" | "right" | null {
        if (host.width <= 480) return null;
        if (x >= rect.left - 24 && x <= rect.left + 9) return "left";
        if (x >= rect.right - 9 && x <= rect.right + 24) return "right";
        return null;
      }

      function verticalDrop(container: HTMLElement): Drop | null {
        const element = nearestBlock(container);
        if (!element) return null;
        const key = keyOf(element);
        if (!key) return null;
        const rect = element.getBoundingClientRect();
        if (element instanceof HTMLElement && element.matches(".body-block-group") &&
            x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          const nested = verticalDrop(element);
          if (nested) return nested;
        }
        return describe(element, { key, before: y < (rect.top + rect.bottom) / 2 });
      }

      const top = nearestBlock(editorRoot);
      if (!(top instanceof HTMLElement)) return null;
      const topRect = top.getBoundingClientRect();
      const topKey = keyOf(top);
      if (!topKey) return null;
      const insideRow = y >= topRect.top && y <= topRect.bottom;
      if (insideRow && top.matches(".body-column-list")) {
        const columns = [...top.querySelectorAll<HTMLElement>(":scope > .body-column")];
        const stacked = columns.length > 1 &&
          columns[1].getBoundingClientRect().top > columns[0].getBoundingClientRect().top;
        const sides = columns.flatMap(column => {
          const bounds = column.getBoundingClientRect();
          const side = stacked ? null : sideAt(bounds);
          if (!side) return [];
          const distance = Math.abs(x - (side === "left" ? bounds.left : bounds.right));
          return [{ column, side, distance }];
        }).sort((a, b) => a.distance - b.distance);
        for (const { column, side } of sides) {
          const key = keyOf(column);
          const next = key ? describe(column, { key, side }) : null;
          if (next) return next;
        }
        for (const column of columns) {
          const bounds = column.getBoundingClientRect();
          if (x >= bounds.left && x <= bounds.right && (!stacked || y >= bounds.top && y <= bounds.bottom)) {
            return verticalDrop(column);
          }
        }
      } else if (insideRow) {
        // Use the content edge for short-measure paragraphs and the wider editor edge as an equivalent target.
        const side = sideAt(topRect) ?? sideAt(rootRect);
        if (side) {
          const next = describe(top, { key: topKey, side });
          if (next) return next;
        }
      }
      return verticalDrop(editorRoot);
    });
  }

  function updateDrop(x: number, y: number) {
    const current = drag.current;
    if (!current?.moved) return;
    setDrop(dropAt(current, x, y));
  }

  function autoScroll() {
    if (!drag.current?.moved) return;
    const { x, y } = pointer.current;
    const edge = 44;
    const scroller = scrollTarget.current;
    const bounds = scroller?.getBoundingClientRect();
    const top = (bounds?.top ?? 0) + edge;
    const bottom = (bounds?.bottom ?? window.innerHeight) - edge;
    const step = y < top ? -Math.ceil((top - y) / 6) : y > bottom ? Math.ceil((y - bottom) / 6) : 0;
    if (step) {
      (scroller ?? window).scrollBy(0, step);
      updateDrop(x, y);
    }
    scrollFrame.current = requestAnimationFrame(autoScroll);
  }

  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!key || event.button !== 0 || editor.isComposing()) return;
    suppressClick.current = false;
    if (event.shiftKey) return;
    const included = selection.keys.includes(key);
    const targets = included ? [...selection.keys] : [key];
    if (!included) selection.clear();
    scrollTarget.current = root && scrollContainer(root);
    drag.current = {
      key, targets, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 6) return;
      setMenu(null);
      current.moved = true;
      setDragging(true);
      scrollFrame.current = requestAnimationFrame(autoScroll);
    }
    updateDrop(event.clientX, event.clientY);
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const target = current.moved && commit ? dropAt(current, event.clientX, event.clientY) : null;
    drag.current = null;
    cancelAnimationFrame(scrollFrame.current);
    setDragging(false);
    setDrop(null);
    suppressClick.current = current.moved;
    if (commit && target) {
      tools.dropBlocks(current.targets, target.target);
      setHovered(current.key);
    }
  }

  function moveFromGrip(direction: -1 | 1, key: NodeKey) {
    const included = selection.keys.includes(key);
    if (!included) selection.clear();
    tools.move(direction, key, included ? selection.keys : [key]);
  }

  function gripKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!key || menu || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    moveFromGrip(event.key === "ArrowUp" ? -1 : 1, key);
  }

  if (!key || !position) return null;
  const action = (label: string, keywords: string, Icon: LucideIcon, run: () => void, disabled = false) =>
    ({ label, keywords, Icon, run, disabled });
  const rootBlock = menu?.kind === "insert" && editor.read("latest", () => $isRootNode($blockMoveParent(key)));
  const options: Option[] = menu?.kind === "insert" ? bodyBlockOptions.filter(option => !option.rootOnly || rootBlock).map(option => ({
    label: option.label,
    keywords: option.keywords,
    Icon: option.Icon,
    run: () => tools.insert(key, option.create, true, menu.above ? "before" : "after"),
  })) : [
    {
      label: "選取區塊",
      keywords: "select block selection",
      Icon: SquareCheck,
      run: () => selection.toggle(key),
      focusEditor: false,
    },
    action("製作區塊副本", "duplicate", Files, () => tools.duplicate(key)),
    action("複製區塊", "copy", Copy, () => tools.copy(key)),
    action("複製區塊 ID", "copy block id", Fingerprint, () => tools.copyId(key)),
    action("複製區塊連結", "copy block link source 來源", Link2, () => {
      void tools.copyLink(key, menu?.returnTo === "gutter" ? pointerSource.current : undefined);
    }),
    action("貼上區塊", "paste", ClipboardPaste, () => tools.paste(key, true), !tools.hasCopy),
    action("上移區塊", "move up", ArrowUp, () => moveFromGrip(-1, key)),
    action("下移區塊", "move down", ArrowDown, () => moveFromGrip(1, key)),
    action("縮排區塊", "indent", IndentIncrease, () => tools.indent(false, key)),
    action("減少縮排", "outdent", IndentDecrease, () => tools.indent(true, key)),
    action("復原", "undo", Undo2, tools.undo, !tools.canUndo),
    action("重做", "redo", Redo2, tools.redo, !tools.canRedo),
    ...(tools.hasTableCell && selected === key
      ? tableActions.map(({ label, action: run }) => action(label, "table", Table2, () => tools.inTable(key, run)))
      : []),
    action("刪除區塊", "delete remove", Trash2, () => tools.remove(key)),
  ];

  return <>
    <div ref={gutter} className="body-gutter" data-open={menu ? true : undefined}
      data-dragging={dragging ? true : undefined} style={{ top: position.top, insetInlineEnd: `calc(100% - var(--gutter-inset) + 3px - ${position.offset}px)` }}>
      <Button
        variant="ghost" iconOnly ref={plus}
        title="在下方插入，按住 Option 或 Alt 可在上方插入" aria-label="插入區塊" aria-haspopup="dialog"
        aria-expanded={menu?.kind === "insert"} aria-controls={menu?.kind === "insert" ? menuId : undefined}
        onMouseDown={event => event.preventDefault()} onClick={event => open("insert", event.altKey)}
      ><Plus aria-hidden="true" /></Button>
      <Button
        variant="ghost" iconOnly ref={grip} className="body-gutter-grip"
        title="拖曳以移動，點一下開啟選單" aria-label="區塊操作" aria-haspopup="dialog" aria-keyshortcuts="Shift+F10"
        aria-expanded={menu?.kind === "actions"} aria-controls={menu?.kind === "actions" ? menuId : undefined}
        onMouseDown={event => event.preventDefault()}
        onPointerEnter={() => setGripActive(true)} onPointerLeave={() => setGripActive(false)}
        onFocus={() => setGripActive(true)} onBlur={() => setGripActive(false)}
        onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)}
        onLostPointerCapture={event => finishDrag(event, false)}
        onKeyDown={gripKeyDown}
        onClick={event => {
          if (event.shiftKey) {
            setMenu(null);
            selection.selectRange(key);
          } else if (event.detail === 0 || !suppressClick.current) {
            open("actions");
          }
          suppressClick.current = false;
        }}
      ><GripVertical aria-hidden="true" /></Button>
    </div>
    {drop && <div className="body-drop-indicator" data-block-drop-indicator
      data-drop-axis={"side" in drop.target ? "vertical" : "horizontal"}
      style={{ top: drop.top, left: drop.left, width: drop.width, height: drop.height }} />}
    {menu && <BlockMenu
      key={menu.kind} id={menuId} menu={menu.kind} options={options}
      position={position} popover={popover}
      onCancel={() => close(true)}
      onBlur={() => close(false)}
      onSelect={option => {
        setMenu(null);
        option.run();
        if (option.focusEditor !== false) editor.focus(undefined, { defaultSelection: "rootStart" });
      }}
    />}
  </>;
}

function BlockMenu({ id, menu, options, position, popover, onCancel, onBlur, onSelect }: {
  id: string;
  menu: Menu["kind"];
  options: Option[];
  position: Position;
  popover: React.Ref<HTMLDivElement>;
  onCancel: () => void;
  onBlur: () => void;
  onSelect: (option: Option) => void;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const visible = options.filter(option => matchesBlockOption(option, query));
  const label = menu === "insert" ? "插入區塊" : "區塊操作";
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    if (event.key === "Enter" && event.target === input.current && buttons[0]) {
      event.preventDefault();
      buttons[0].click();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = buttons.findIndex(button => button === event.target);
      if (event.key === "ArrowDown") (buttons[index + 1] ?? input.current)?.focus();
      else if (index < 0) buttons.at(-1)?.focus();
      else (buttons[index - 1] ?? input.current)?.focus();
    }
  }

  const side = menu === "actions" ? position.side : undefined;
  return <div ref={popover} id={id} className="body-gutter-menu" role="dialog" aria-label={label}
    data-above={!side && position.above || undefined} data-side={Boolean(side) || undefined}
    style={{
      top: side?.top ?? position.top,
      left: side?.left,
      maxHeight: side?.height ?? position.available,
      "--gutter-offset": `${position.offset}px`,
      "--gutter-menu-width": `${menuWidth}px`,
    } as CSSProperties}
    onKeyDown={handleKey}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onBlur();
    }}>
    <label className="body-gutter-search">
      <Search size={15} aria-hidden="true" />
      <input type="search" aria-label={menu === "insert" ? "搜尋區塊類型" : "搜尋區塊操作"}
        placeholder="搜尋…" ref={input} value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="body-gutter-options">
      {visible.map(option => <Button key={option.label} variant="ghost"
        disabled={option.disabled} onClick={() => onSelect(option)}>
        <option.Icon aria-hidden="true" />{option.label}
      </Button>)}
      {!visible.length && <p role="status">沒有符合的選項</p>}
    </div>
  </div>;
}
