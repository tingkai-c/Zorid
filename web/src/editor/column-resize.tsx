import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $isColumn } from "@zorid/core/body";
import { $getNodeByKey, $getNearestNodeFromDOMNode, HISTORY_PUSH_TAG, SKIP_DOM_SELECTION_TAG } from "lexical";
import { useLayoutEffect, useRef, useState } from "react";
import "./column-resize.css";

type Divider = {
  left: HTMLElement; right: HTMLElement; index: number; key: string; nextKey: string;
  x: number; y: number; height: number; leftWidth: number; rightWidth: number;
};
type Gesture = { divider: Divider; startX: number; weight: number; nextWeight: number; fraction: number };

function fractionAt(divider: Divider, delta: number) {
  const total = divider.leftWidth + divider.rightWidth;
  const minimum = Math.min(72, total / 4);
  return Math.max(minimum, Math.min(total - minimum, divider.leftWidth + delta)) / total;
}

export function ColumnResizePlugin() {
  const [editor] = useLexicalComposerContext();
  const [dividers, setDividers] = useState<Divider[]>([]);
  const gesture = useRef<Gesture | null>(null);

  // Keep the controls outside contenteditable. They should never be serialized or copied.
  useLayoutEffect(() => {
    let frame = 0;
    let observed = new Set<Element>();
    const observer = new ResizeObserver(schedule);
    function measure() {
      const root = editor.getRootElement();
      const host = root?.parentElement;
      if (!root || !host) return;
      const origin = host.getBoundingClientRect();
      const next: Divider[] = [];
      const elements = new Set<Element>([root]);
      editor.read(() => {
        for (const row of root.querySelectorAll<HTMLElement>(".body-column-list")) {
          const rowBounds = row.getBoundingClientRect();
          elements.add(row);
          const columns = Array.from(row.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(".body-column"));
          columns.forEach((column, index) => {
            elements.add(column);
            const neighbor = columns[index + 1];
            if (!neighbor) return;
            const a = column.getBoundingClientRect();
            const b = neighbor.getBoundingClientRect();
            if (b.left < a.right - 1 || !a.width || !b.width) return;
            const left = $getNearestNodeFromDOMNode(column);
            const right = $getNearestNodeFromDOMNode(neighbor);
            if (!$isColumn(left) || !$isColumn(right)) return;
            next.push({ left: column, right: neighbor, key: left.getKey(), nextKey: right.getKey(), index,
              x: (a.right + b.left) / 2 - origin.left, y: rowBounds.top - origin.top,
              height: rowBounds.height, leftWidth: a.width, rightWidth: b.width });
          });
        }
      });
      for (const el of observed) if (!elements.has(el)) observer.unobserve(el);
      for (const el of elements) if (!observed.has(el)) observer.observe(el);
      observed = elements;
      setDividers(previous => previous.length === next.length && previous.every((a, i) => {
        const b = next[i];
        return a.left === b.left && a.right === b.right && a.index === b.index && a.x === b.x && a.y === b.y &&
          a.height === b.height && a.leftWidth === b.leftWidth && a.rightWidth === b.rightWidth;
      }) ? previous : next);
    }
    function schedule() { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); }
    const unregister = editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
      if (dirtyElements.size || dirtyLeaves.size) schedule();
    });
    schedule();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); unregister(); };
  }, [editor]);

  function begin(divider: Divider, x: number) {
    return editor.read(() => {
      const left = $getNodeByKey(divider.key);
      const right = $getNodeByKey(divider.nextKey);
      if (!$isColumn(left) || !$isColumn(right) || !left.getNextSibling()?.is(right)) return null;
      return { divider, startX: x, weight: left.getWidth(), nextWeight: right.getWidth(),
        fraction: divider.leftWidth / (divider.leftWidth + divider.rightWidth) };
    });
  }
  function finish(action: Gesture, commit: boolean) {
    const { divider, weight, nextWeight, fraction } = action;
    editor.update(() => {
      const left = $getNodeByKey(divider.key);
      const right = $getNodeByKey(divider.nextKey);
      if (!$isColumn(left) || !$isColumn(right)) return;
      // A collaborator may have moved or resized these columns while the pointer was held.
      if (commit && left.getNextSibling()?.is(right) && left.getWidth() === weight && right.getWidth() === nextWeight) {
        const sum = weight + nextWeight;
        left.setWidth(sum * fraction);
        right.setWidth(sum * (1 - fraction));
      }
      divider.left.style.setProperty("--column-weight", String(left.getWidth()));
      divider.right.style.setProperty("--column-weight", String(right.getWidth()));
    }, { discrete: true, tag: [HISTORY_PUSH_TAG, SKIP_DOM_SELECTION_TAG] });
  }

  return dividers.map(divider => <div key={divider.key + ":" + divider.nextKey}
    className="body-column-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={`調整第 ${divider.index + 1}、${divider.index + 2} 欄寬度`}
    aria-valuemin={Math.round(100 * fractionAt(divider, -Infinity))}
    aria-valuemax={Math.round(100 * fractionAt(divider, Infinity))}
    aria-valuenow={Math.round(100 * divider.leftWidth / (divider.leftWidth + divider.rightWidth))}
    style={{ left: divider.x, top: divider.y, height: divider.height }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      gesture.current = begin(divider, event.clientX);
      if (gesture.current) event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const active = gesture.current;
      if (!active || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      active.fraction = fractionAt(active.divider, event.clientX - active.startX);
      const sum = active.weight + active.nextWeight;
      active.divider.left.style.setProperty("--column-weight", String(sum * active.fraction));
      active.divider.right.style.setProperty("--column-weight", String(sum * (1 - active.fraction)));
    }}
    onPointerUp={event => {
      const active = gesture.current;
      if (!active || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      gesture.current = null;
      active.fraction = fractionAt(active.divider, event.clientX - active.startX);
      finish(active, event.clientX !== active.startX);
    }}
    onLostPointerCapture={() => {
      if (gesture.current) finish(gesture.current, false);
      gesture.current = null;
    }}
    onKeyDown={event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const active = begin(divider, 0);
      if (!active) return;
      event.preventDefault();
      const step = (divider.leftWidth + divider.rightWidth) * 0.05;
      const delta = { ArrowLeft: -step, ArrowRight: step, Home: -Infinity, End: Infinity }[event.key]!;
      active.fraction = fractionAt(divider, delta);
      finish(active, true);
    }} />);
}
