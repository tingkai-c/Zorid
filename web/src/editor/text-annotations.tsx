import type { CommentAnchor } from "@zorid/core";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getAnchorAndFocusForUserState, type Binding } from "@lexical/yjs";
import {
  $getNodeByKey, $getSelection, $isRangeSelection, $isTextNode, getDOMTextNode, type LexicalEditor, type Point,
} from "lexical";
import { MessageSquarePlus } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  createRelativePositionFromTypeIndex, decodeRelativePosition, encodeRelativePosition, XmlText,
} from "yjs";
import { usePageDiscussion } from "../page-comments";
import { Button } from "../ui/button";
import { bodyBindings } from "./collaboration";

const utf8 = new TextEncoder();
const annotationName = "zorid-annotation";
const activeName = "zorid-active-annotation";

function encodePoint(binding: Binding, point: Point, assoc: number) {
  const collab = binding.collabNodeMap.get(point.key);
  if (!collab) return;
  let shared = collab.getSharedType();
  let offset = point.offset;
  if ("_text" in collab) {
    const start = collab.getOffset();
    if (start < 0) return;
    shared = collab._parent.getSharedType();
    offset += start + 1;
  } else if ("_children" in collab && point.type === "element") {
    offset = collab._children.slice(0, offset).reduce((total, node) => total + node.getSize(), 0);
  }
  if (!(shared instanceof XmlText) || offset < 0 || offset > shared.length) return;
  return btoa(String.fromCharCode(...encodeRelativePosition(createRelativePositionFromTypeIndex(shared, offset, assoc))));
}

function selectedAnchor(editor: LexicalEditor): CommentAnchor | undefined {
  const binding = bodyBindings.get(editor);
  if (!binding || editor.isComposing()) return;
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || selection.isCollapsed()) return;
    const quote = selection.getTextContent().trim();
    if (!quote || utf8.encode(quote).length > 48 * 1024) return;

    const [first, last] = selection.isBackward()
      ? [selection.focus, selection.anchor] : [selection.anchor, selection.focus];
    const start = encodePoint(binding, first, 0);
    const end = encodePoint(binding, last, -1);
    if (start && end) return { start, end, quote };
  });
}

function anchorRange(editor: LexicalEditor, binding: Binding, anchor: CommentAnchor) {
  try {
    const { anchorKey, anchorOffset, focusKey, focusOffset } = $getAnchorAndFocusForUserState(binding, {
      anchorPos: decodeRelativePosition(Uint8Array.from(atob(anchor.start), char => char.charCodeAt(0))),
      focusPos: decodeRelativePosition(Uint8Array.from(atob(anchor.end), char => char.charCodeAt(0))),
      color: "", name: "", focusing: false, awarenessData: {},
    });
    if (!anchorKey || !focusKey) return;
    const start = editor.getElementByKey(anchorKey);
    const end = editor.getElementByKey(focusKey);
    if (!start || !end) return;
    const range = start.ownerDocument.createRange();
    range.setStart($isTextNode($getNodeByKey(anchorKey)) ? getDOMTextNode(start) ?? start : start, anchorOffset);
    range.setEnd($isTextNode($getNodeByKey(focusKey)) ? getDOMTextNode(end) ?? end : end, focusOffset);
    if (!range.collapsed && range.toString().trim()) return range;
  } catch {
    // A saved range can be absent if the source was deleted or an older client supplied invalid positions.
  }
}

function highlight(name: string, range: Range) {
  if (!CSS.highlights || typeof Highlight === "undefined") return;
  let entry = CSS.highlights.get(name);
  if (!entry) {
    entry = new Highlight();
    if (name === activeName) entry.priority = 1;
    CSS.highlights.set(name, entry);
  }
  entry.add(range);
}

function unhighlight(name: string, range: Range) {
  const entry = CSS.highlights?.get(name);
  entry?.delete(range);
  if (entry && !entry.size) CSS.highlights.delete(name);
}

interface SelectionPosition {
  anchor: CommentAnchor;
  left: number;
  top: number;
}

export function TextAnnotations() {
  const [editor] = useLexicalComposerContext();
  const discussion = usePageDiscussion();
  const threads = discussion?.threads;
  const activeThread = discussion?.activeThread;
  const draftAnchor = discussion?.open ? discussion.draftAnchor : undefined;
  const setMissing = discussion?.setMissing;
  const locationRequest = discussion?.locationRequest;
  const [position, setPosition] = useState<SelectionPosition>();
  const ranges = useRef(new Map<string, Range>());

  const annotate = useEffectEvent((anchor: CommentAnchor) => {
    discussion?.annotate(anchor);
    setPosition(undefined);
  });
  const activate = useEffectEvent((id: string) => discussion?.activateThread(id));

  useEffect(() => {
    if (!threads || !setMissing) return;
    const currentThreads = threads;
    const reportMissing = setMissing;
    let frame = 0;
    let highlighted: [string, Range][] = [];
    function clear() {
      highlighted.forEach(([name, range]) => unhighlight(name, range));
      highlighted = [];
      ranges.current.clear();
    }
    function update() {
      clear();
      const binding = bodyBindings.get(editor);
      if (!binding) return;
      const missing = new Set<string>();
      function show(range: Range, name: string) {
        highlight(name, range);
        highlighted.push([name, range]);
      }
      editor.getEditorState().read(() => {
        for (const thread of currentThreads) {
          if (!thread.anchor) continue;
          const range = anchorRange(editor, binding, thread.anchor);
          if (range) {
            ranges.current.set(thread.id, range);
            show(range, thread.id === activeThread ? activeName : annotationName);
          } else {
            missing.add(thread.id);
          }
        }
        const pending = draftAnchor && anchorRange(editor, binding, draftAnchor);
        if (pending) show(pending, activeName);
      });
      reportMissing(previous => {
        if (previous.size === missing.size && [...missing].every(id => previous.has(id))) return previous;
        return missing;
      });
    }
    update();
    const unregister = editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
      if (!dirtyElements.size && !dirtyLeaves.size) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    });
    return () => {
      unregister();
      cancelAnimationFrame(frame);
      clear();
    };
  }, [editor, threads, activeThread, draftAnchor, setMissing]);

  useEffect(() => {
    if (!locationRequest) return;
    const range = ranges.current.get(locationRequest.id);
    const start = range?.startContainer;
    const target = start instanceof HTMLElement ? start : start?.parentElement;
    target?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [locationRequest]);

  const hasDiscussion = discussion !== null;
  useEffect(() => {
    if (!hasDiscussion) return;
    let frame = 0;
    function updateSelectionAction() {
      const root = editor.getRootElement();
      const selection = root?.ownerDocument.getSelection();
      if (!root || !selection?.rangeCount || selection.isCollapsed
        || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) {
        setPosition(undefined);
        return;
      }
      const anchor = selectedAnchor(editor);
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      if (!anchor || rect.bottom < 0 || rect.top > window.innerHeight) {
        setPosition(undefined);
      } else {
        setPosition({
          anchor,
          left: Math.max(8, Math.min(rect.right - 116, window.innerWidth - 132)),
          top: rect.top >= 48 ? rect.top - 44 : rect.bottom + 6,
        });
      }
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateSelectionAction);
    }
    function shortcut(event: KeyboardEvent) {
      if ((!event.metaKey && !event.ctrlKey) || !event.shiftKey || event.code !== "KeyM" || event.isComposing) return;
      const anchor = selectedAnchor(editor);
      if (!anchor) return;
      event.preventDefault();
      annotate(anchor);
    }
    function openHighlight(event: MouseEvent) {
      const element = event.target;
      if (event.detail !== 1 || event.defaultPrevented || !(element instanceof HTMLElement)
        || element.closest("a, button, input, textarea, select")
        || !element.ownerDocument.getSelection()?.isCollapsed) return;
      for (const [id, range] of ranges.current) {
        const hit = [...range.getClientRects()].some(rect =>
          event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom);
        if (hit) {
          activate(id);
          return;
        }
      }
    }
    const unsubscribe = editor.registerRootListener((root, previousRoot) => {
      previousRoot?.removeEventListener("keydown", shortcut);
      previousRoot?.removeEventListener("click", openHighlight);
      root?.addEventListener("keydown", shortcut);
      root?.addEventListener("click", openHighlight);
    });
    document.addEventListener("selectionchange", schedule);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      const root = editor.getRootElement();
      root?.removeEventListener("keydown", shortcut);
      root?.removeEventListener("click", openHighlight);
      unsubscribe();
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [editor, hasDiscussion]);

  if (!discussion || !position) return null;
  return <Button className="comment-selection-action" style={{ left: position.left, top: position.top }}
    aria-keyshortcuts="Control+Shift+M Meta+Shift+M" onPointerDown={event => event.preventDefault()}
    onClick={() => {
      discussion.annotate(position.anchor);
      setPosition(undefined);
    }}>
    <MessageSquarePlus size={15} aria-hidden="true" /> 選字留言
  </Button>;
}
