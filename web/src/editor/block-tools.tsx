import {
  $generateNodesFromSerializedNodes,
  $insertGeneratedNodes,
  copyToClipboard,
  type BaseSerializedNode,
} from "@lexical/clipboard";
import { $isCodeNode } from "@lexical/code";
import { $isListItemNode } from "@lexical/list";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $deleteTableColumnAtSelection,
  $deleteTableRowAtSelection,
  $findCellNode,
  $insertTableColumnAtSelection,
  $insertTableRowAtSelection,
  $isTableCellNode,
  $isTableSelection,
} from "@lexical/table";
import {
  $createBlockGroup,
  $createBodyParagraph,
  $createColumn,
  $createColumnList,
  $getBlockId,
  $isBlockGroup,
  $isBodyBlock,
  $isColumn,
  $isColumnList,
  $preserveAdjacentListBlocks,
  $renewBlockId,
  bodyNodes,
} from "@zorid/core/body";
import { sourceHref } from "@zorid/core/source";
import {
  $addUpdateTag,
  $createNodeSelection,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getSelection,
  $getRoot,
  $isElementNode,
  $isNodeSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  HISTORY_PUSH_TAG,
  INDENT_CONTENT_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
  OUTDENT_CONTENT_COMMAND,
  ParagraphNode,
  PASTE_COMMAND,
  REDO_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  UNDO_COMMAND,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import {
  ArrowDown, ArrowUp, ClipboardPaste, Copy, Fingerprint,
  Link2, Redo2, Undo2, type LucideIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "../ui/button";
import type { DocumentSyncStatus } from "../sync/document";
import { blockMoveTagPrefix, bodyUndoManagers } from "./collaboration";

const clipboardType = "application/x-lexical-editor";
export const bodyNamespace = "KlacBody";

type BlockClipboard = { namespace: string; nodes: BaseSerializedNode[]; wholeBlock?: true };
let copiedBlock: BlockClipboard | undefined;
const clipboardListeners = new Set<() => void>();

function subscribeClipboard(listener: () => void) {
  clipboardListeners.add(listener);
  return () => { clipboardListeners.delete(listener); };
}

const hasCopiedBlock = () => Boolean(copiedBlock);

function $serializeTree(node: LexicalNode): BaseSerializedNode {
  const json = node.exportJSON();
  if ($isElementNode(node)) {
    return { ...json, children: node.getChildren().map($serializeTree) } as BaseSerializedNode;
  }
  return json;
}

function $renewTree(node: LexicalNode) {
  if ($isBodyBlock(node)) $renewBlockId(node);
  if ($isElementNode(node)) node.getChildren().forEach($renewTree);
}

function $selectBlock(node: LexicalNode) {
  if ($isElementNode(node)) {
    node.selectStart();
  } else {
    const selection = $createNodeSelection();
    selection.add(node.getKey());
    $setSelection(selection);
  }
}

function $activeNode() {
  const selection = $getSelection();
  if ($isRangeSelection(selection) || $isTableSelection(selection)) return selection.anchor.getNode();
  if ($isNodeSelection(selection)) return selection.getNodes()[0] ?? null;
  return null;
}

function $topBlock(node: LexicalNode | null) {
  if (!node || $isRootNode(node)) return null;
  const top = node.getTopLevelElement() ?? node;
  return $isColumnList(top) ? $gutterBlock(node) : $isBodyBlock(top) ? top : null;
}

export function $gutterBlock(node: LexicalNode | null) {
  while (node && !$isRootNode(node)) {
    const parent = node.getParent();
    if ($isBlockContainer(parent) && $isBodyBlock(node) && !$isColumn(node)) return node;
    node = parent;
  }
  return null;
}

function $isBlockContainer(node: LexicalNode | null | undefined) {
  return $isRootNode(node) || $isBlockGroup(node) || $isColumn(node);
}

export function $blockMoveParent(key: NodeKey) {
  const parent = $getNodeByKey(key)?.getParent();
  return $isBlockContainer(parent) ? parent : null;
}

export function $blockMoveSiblings(key: NodeKey) {
  return $blockMoveParent(key)?.getChildren().map(node => node.getKey()) ?? [];
}

export function blockMoveDestination(siblings: readonly NodeKey[], targets: readonly NodeKey[], boundary: number) {
  if (boundary < 0 || boundary > siblings.length) return null;
  const moving = new Set(targets);
  const ordered = siblings.filter(key => moving.has(key));
  if (!ordered.length || ordered.length !== moving.size) return null;

  // Compare the resulting order with the current order after excluding the moving
  // blocks from the insertion boundary. A drop inside a contiguous selection is a no-op.
  const at = siblings.slice(0, boundary).filter(key => !moving.has(key)).length;
  if (ordered.every((key, index) => siblings[at + index] === key)) return null;
  const remaining = siblings.filter(key => !moving.has(key));
  const next = remaining[at];
  if (next !== undefined) return { key: next, before: true };
  const last = remaining.at(-1);
  return last === undefined ? null : { key: last, before: false };
}

export type BlockDrop = { key: NodeKey; before: boolean } | { key: NodeKey; side: "left" | "right" };

export function $blockDropPlan(targets: readonly NodeKey[], drop: BlockDrop) {
  const source = targets[0] && $blockMoveParent(targets[0]);
  const target = $getNodeByKey(drop.key);
  if (!source || !target) return null;
  const moving = new Set(targets);
  const blocks = source.getChildren().filter(block => moving.has(block.getKey()));
  if (!blocks.length || blocks.length !== moving.size || target.getParents().some(node => moving.has(node.getKey()))) return null;

  const parent = target.getParent();
  if ("side" in drop) {
    if (blocks.some($isColumnList)) return null;
    if ($isColumn(target) && $isColumnList(parent) && (!target.is(source) || blocks.length < target.getChildrenSize())) {
      return { source, blocks, target, parent };
    }
    if ($isRootNode(parent) && !$isColumnList(target) && !moving.has(target.getKey())) {
      return { source, blocks, target, parent };
    }
    return null;
  }

  if (!$isBlockContainer(parent)) return null;
  if (!$isRootNode(parent) && blocks.some($isColumnList)) return null;
  if (parent.is(source)) {
    const siblings = parent.getChildrenKeys();
    const boundary = siblings.indexOf(drop.key) + (drop.before ? 0 : 1);
    const destination = blockMoveDestination(siblings, targets, boundary);
    if (!destination) return null;
    const neighbor = $getNodeByKey(destination.key);
    return neighbor ? { source, blocks, target: neighbor, parent, before: destination.before } : null;
  }
  return { source, blocks, target, parent, before: drop.before };
}

function $tagMovedBlock(block: LexicalNode) {
  const id = $getBlockId(block);
  if (id) $addUpdateTag(blockMoveTagPrefix + id);
}

function $placeBlocks(blocks: LexicalNode[], target: LexicalNode, before: boolean) {
  if (before) {
    for (const block of blocks) target.insertBefore(block);
  } else {
    let after = target;
    for (const block of blocks) after = after.insertAfter(block);
  }
}

function $collapseSourceColumn(source: LexicalNode) {
  if (!$isColumn(source) || !source.isEmpty()) return;
  const row = source.getParent();
  source.remove();
  if (!$isColumnList(row) || row.getChildrenSize() !== 1) return;
  const column = row.getFirstChild();
  if (!$isColumn(column)) return;
  for (const block of column.getChildren()) {
    // Unwrapping also moves these blocks, so peer edits must follow them through undo.
    $tagMovedBlock(block);
    row.insertBefore(block);
    $preserveAdjacentListBlocks(block);
  }
  const following = row.getNextSibling();
  row.remove();
  if (following) $preserveAdjacentListBlocks(following);
}

function $indentNode(anchor: LexicalNode, outdent: boolean) {
  let node: LexicalNode | null = anchor;
  while (node && !$isRootNode(node)) {
    const parent: LexicalNode | null = node.getParent();
    if ($isListItemNode(node) || $isTableCellNode(node) || $isCodeNode(node)) return false;
    if ($isBodyBlock(node) && !$isColumnList(node) && $isBlockContainer(parent)) {
      if (outdent) {
        if (!$isBlockGroup(parent)) return false;
        const following = node.getNextSiblings();
        parent.insertAfter(node);
        if (following.length > 0) {
          const group = $createBlockGroup().append(...following);
          node.insertAfter(group);
        }
        if (parent.isEmpty()) parent.remove();
      } else {
        const previous = node.getPreviousSibling();
        if ($isBlockGroup(previous)) {
          previous.append(node);
        } else {
          const group = $createBlockGroup();
          node.insertBefore(group);
          group.append(node);
        }
      }
      return true;
    }
    node = parent;
  }
  return false;
}

const syncLabels = {
  syncing: "同步中",
  synced: "已同步",
  offline: "離線",
  error: "同步失敗",
};

export function BodySyncIndicator({ status, retry, inline = false, visuallyHidden = false }: {
  status: DocumentSyncStatus;
  retry?: () => void;
  inline?: boolean;
  visuallyHidden?: boolean;
}) {
  const state = status.pending && status.state === "synced" ? "syncing" : status.state;
  return <div className={`body-status${visuallyHidden ? " visually-hidden" : ""}`}>
    <span
      role="status"
      title={status.error?.message}
      data-body-sync={!inline ? state : undefined}
      data-body-pending={!inline ? status.pending : undefined}
    >
      {state === "offline" && status.pending ? "離線 · 待同步" : syncLabels[state]}
    </span>
    {state === "error" && retry && !visuallyHidden &&
      <Button variant="outline" onClick={retry}>重試</Button>}
  </div>;
}

type BlockTools = ReturnType<typeof useBlockTools> & { status: DocumentSyncStatus; retry: () => void };
const BlockToolsContext = createContext<BlockTools | null>(null);

function useBlockTools(workspaceId: string, objectId: string) {
  const [editor] = useLexicalComposerContext();
  const [activeBlock, setActiveBlock] = useState<NodeKey | null>(null);
  const [hasTableCell, setHasTableCell] = useState(false);
  const hasCopy = useSyncExternalStore(subscribeClipboard, hasCopiedBlock, hasCopiedBlock);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState("");
  const lastNode = useRef<NodeKey | null>(null);

  useEffect(() => {
    const undo = bodyUndoManagers.get(editor);
    const updateUndo = () => {
      setCanUndo(undo?.canUndo() ?? false);
      setCanRedo(undo?.canRedo() ?? false);
    };
    const stackEvents = ["stack-item-added", "stack-item-updated", "stack-item-popped", "stack-cleared"] as const;
    for (const event of stackEvents) undo?.on(event, updateUndo);
    updateUndo();

    const unregister = mergeRegister(
      ...[ParagraphNode, ...bodyNodes].map(Node => editor.registerMutationListener(Node, (mutations) => {
        editor.read("latest", () => {
          for (const [key, mutation] of mutations) {
            if (mutation === "destroyed") continue;
            const node = $getNodeByKey(key);
            const id = node && $getBlockId(node);
            if (id) editor.getElementByKey(key)?.setAttribute("data-block-id", id);
          }
        });
      })),
      editor.registerUpdateListener(({ editorState, prevEditorState }) => {
        if (editorState === prevEditorState) return;
        editorState.read(() => {
          const anchor = $activeNode();
          if (anchor && !$isRootNode(anchor)) lastNode.current = anchor.getKey();
          const node = anchor ?? (lastNode.current ? $getNodeByKey(lastNode.current) : null);
          setActiveBlock($gutterBlock(node)?.getKey() ?? $getRoot().getFirstChild()?.getKey() ?? null);
          setHasTableCell(Boolean(node && $findCellNode(node)));
        });
      }),
      editor.registerCommand(KEY_TAB_COMMAND, (event) => {
        if (editor.isComposing() || editor.getRootElement()?.hasAttribute("aria-activedescendant")) return false;
        const node = $activeNode();
        if (!node || $findCellNode(node)) return false;
        let ancestor: LexicalNode | null = node;
        while (ancestor && !$isRootNode(ancestor)) {
          if ($isListItemNode(ancestor)) {
            event.preventDefault();
            $addUpdateTag(HISTORY_PUSH_TAG);
            editor.dispatchCommand(event.shiftKey ? OUTDENT_CONTENT_COMMAND : INDENT_CONTENT_COMMAND, undefined);
            return true;
          }
          if ($isCodeNode(ancestor)) return false;
          ancestor = ancestor.getParent();
        }
        return false;
      }, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(CLICK_COMMAND, (event) => {
        if (!(event.target instanceof HTMLHRElement)) return false;
        const node = $getNearestNodeFromDOMNode(event.target);
        if (!node) return false;
        $selectBlock(node);
        return true;
      }, COMMAND_PRIORITY_LOW),
      editor.registerCommand(PASTE_COMMAND, (event) => {
        if (!(event instanceof ClipboardEvent) || !event.clipboardData) return false;
        const json = event.clipboardData.getData(clipboardType);
        const selection = $getSelection();
        if (!json || !$isRangeSelection(selection)) return false;
        let data: BlockClipboard;
        let nodes: LexicalNode[];
        try {
          data = JSON.parse(json);
          if (data.namespace !== bodyNamespace || !Array.isArray(data.nodes) || !data.nodes.length) return false;
          nodes = $generateNodesFromSerializedNodes(data.nodes);
          nodes.forEach($renewTree);
        } catch {
          return false;
        }
        event.preventDefault();
        $addUpdateTag(HISTORY_PUSH_TAG);
        const block = $topBlock(selection.anchor.getNode());
        if (data.wholeBlock && block && selection.isCollapsed()) {
          let after: LexicalNode = block;
          for (const node of nodes) {
            after.insertAfter(node);
            $preserveAdjacentListBlocks(node);
            after = node;
          }
          $selectBlock(after);
        } else {
          $insertGeneratedNodes(editor, nodes, selection);
        }
        return true;
      }, COMMAND_PRIORITY_HIGH),
    );
    return () => {
      unregister();
      for (const event of stackEvents) undo?.off(event, updateUndo);
    };
  }, [editor]);

  function $anchor(target: NodeKey, preferSelection: boolean) {
    const selected = $activeNode() ?? (lastNode.current ? $getNodeByKey(lastNode.current) : null);
    if (preferSelection && $gutterBlock(selected)?.getKey() === target) return selected;
    return $getNodeByKey(target);
  }

  function withAnchor(action: (anchor: LexicalNode) => void, target: NodeKey, preferSelection = false) {
    editor.update(() => {
      const anchor = $anchor(target, preferSelection);
      if (!anchor) return;
      $addUpdateTag(HISTORY_PUSH_TAG);
      action(anchor);
    });
  }

  function move(direction: -1 | 1, target: NodeKey, targets: readonly NodeKey[] = [target]) {
    const destination = editor.read("latest", () => {
      const siblings = $blockMoveSiblings(target);
      const moving = new Set(targets);
      const ordered = siblings.filter(key => moving.has(key));
      const edge = direction < 0 ? ordered[0] : ordered.at(-1);
      if (!edge) return null;
      const boundary = siblings.indexOf(edge) + (direction < 0 ? -1 : 2);
      return blockMoveDestination(siblings, targets, boundary);
    });
    if (destination) moveBlocks(targets, destination.key, destination.before);
  }

  function moveBlocks(targets: readonly NodeKey[], neighbor: NodeKey, before: boolean) {
    dropBlocks(targets, { key: neighbor, before });
  }

  function dropBlocks(targets: readonly NodeKey[], drop: BlockDrop) {
    editor.update(() => {
      const plan = $blockDropPlan(targets, drop);
      if (!plan) return;
      const { source, blocks, target, parent, before } = plan;
      const moving = new Set(targets);
      const following = new Set(blocks
        .map(block => block.getNextSibling())
        .filter(node => node && !moving.has(node.getKey())));

      $addUpdateTag(HISTORY_PUSH_TAG);
      if ("side" in drop) {
        const column = $createColumn();
        column.clear();
        blocks.forEach($tagMovedBlock);
        if ($isColumn(target)) {
          $placeBlocks([column], target, drop.side === "left");
        } else {
          const row = $createColumnList();
          const existing = $createColumn();
          existing.clear();
          const after = target.getNextSibling();
          target.insertBefore(row);
          $tagMovedBlock(target);
          existing.append(target);
          row.append(...(drop.side === "left" ? [column, existing] : [existing, column]));
          if (after) following.add(after);
        }
        column.append(...blocks);
      } else if (parent.is(source)) {
        const siblings = parent.getChildren();
        const destinationIndex = siblings.findIndex(block => block.is(target));
        const firstAffected = Math.min(siblings.indexOf(blocks[0]), destinationIndex);
        const lastAffected = Math.max(siblings.indexOf(blocks[blocks.length - 1]), destinationIndex);
        siblings.slice(firstAffected, lastAffected + 1).forEach($tagMovedBlock);
        $placeBlocks(blocks, target, Boolean(before));
      } else {
        blocks.forEach($tagMovedBlock);
        $placeBlocks(blocks, target, Boolean(before));
        if ($isColumn(parent) && $isParagraphNode(target) && target.isEmpty() && parent.getChildrenSize() === blocks.length + 1) {
          target.remove();
        }
      }

      $collapseSourceColumn(source);
      for (const block of blocks) $preserveAdjacentListBlocks(block);
      for (const node of following) {
        if (node?.isAttached()) $preserveAdjacentListBlocks(node);
      }
    }, { discrete: true, tag: SKIP_DOM_SELECTION_TAG });
  }

  function insert(target: NodeKey, create: (anchor: LexicalNode) => LexicalNode, selectFollowing = false, position: "before" | "after" = "after") {
    withAnchor(anchor => {
      const block = create(anchor);
      if (position === "before") anchor.insertBefore(block);
      else anchor.insertAfter(block);
      $preserveAdjacentListBlocks(block);
      if (selectFollowing && !$isElementNode(block)) {
        const paragraph = $createBodyParagraph();
        block.insertAfter(paragraph);
        $selectBlock(paragraph);
      } else {
        $selectBlock(block);
      }
    }, target);
  }

  function duplicate(target: NodeKey) {
    insert(target, source => {
      const [duplicate] = $generateNodesFromSerializedNodes([$serializeTree(source)]);
      $renewTree(duplicate);
      return duplicate;
    });
  }

  function remove(target: NodeKey) {
    withAnchor(block => {
      const parent = block.getParent();
      const next = block.getNextSibling() ?? block.getPreviousSibling()
        ?? (!$isBlockGroup(parent) ? null : parent.getNextSibling() ?? parent.getPreviousSibling());
      block.remove();
      if (next) {
        $preserveAdjacentListBlocks(next);
        $selectBlock(next);
      } else {
        const paragraph = $createBodyParagraph();
        $getRoot().append(paragraph);
        $selectBlock(paragraph);
      }
    }, target);
  }

  function copy(target: NodeKey) {
    editor.read(() => {
      const block = $getNodeByKey(target);
      if (!block) return;
      copiedBlock = { namespace: bodyNamespace, nodes: [$serializeTree(block)], wholeBlock: true };
      clipboardListeners.forEach(listener => listener());
      void copyToClipboard(editor, null, {
        [clipboardType]: JSON.stringify(copiedBlock),
        "text/plain": block.getTextContent(),
      });
    });
  }

  function copyId(target: NodeKey) {
    const id = editor.read(() => {
      const block = $getNodeByKey(target);
      return block ? $getBlockId(block) : null;
    });
    if (id) void navigator.clipboard?.writeText(id).catch(() => undefined);
  }

  async function copyLink(target: NodeKey, pointer?: NodeKey) {
    const id = editor.read(() => {
      const block = $getNodeByKey(target);
      if (!block) return null;
      const last = lastNode.current;
      const candidate = (pointer ? $getNodeByKey(pointer) : null) ??
        $activeNode() ?? (last ? $getNodeByKey(last) : null);
      let node = $gutterBlock(candidate)?.getKey() === target ? candidate : block;
      while (node) {
        const id = $getBlockId(node);
        if (id) return id;
        if (node.is(block)) break;
        node = node.getParent();
      }
      return null;
    });
    if (!id) return;
    const href = new URL(sourceHref({ workspaceId, objectId, blockId: id }), location.origin).href;
    const copied = await copyToClipboard(editor, null, { "text/plain": href }).catch(() => false);
    setClipboardNotice(copied ? "已複製區塊連結。" : "無法複製區塊連結。請重試。");
  }

  function paste(target: NodeKey, focusPasted = false) {
    withAnchor(block => {
      if (!copiedBlock) return;
      const [copy] = $generateNodesFromSerializedNodes(copiedBlock.nodes);
      $renewTree(copy);
      block.insertAfter(copy);
      $preserveAdjacentListBlocks(copy);
      if (focusPasted) $selectBlock(copy);
    }, target);
  }

  function indent(outdent: boolean, target: NodeKey) {
    withAnchor(anchor => {
      if ($indentNode(anchor, outdent)) return;
      const selection = $activeNode();
      if (selection && $gutterBlock(selection)?.getKey() === target && !$findCellNode(anchor)) {
        editor.dispatchCommand(outdent ? OUTDENT_CONTENT_COMMAND : INDENT_CONTENT_COMMAND, undefined);
      }
    }, target, true);
  }

  function inTable(target: NodeKey, action: () => void) {
    withAnchor(anchor => {
      const cell = $findCellNode(anchor);
      if (!cell) return;
      const selected = $activeNode();
      if (!selected || $findCellNode(selected) !== cell) cell.selectStart();
      action();
    }, target, true);
  }

  return {
    activeBlock, hasTableCell, hasCopy, canUndo, canRedo, move, moveBlocks, dropBlocks, insert, duplicate, remove,
    copy, copyId, copyLink, clipboardNotice, paste, indent, inTable,
    undo: () => editor.dispatchCommand(UNDO_COMMAND, undefined),
    redo: () => editor.dispatchCommand(REDO_COMMAND, undefined),
  };
}

export function BodyBlockToolsProvider({ status, retry, workspaceId, objectId, children }: {
  status: DocumentSyncStatus;
  retry: () => void;
  workspaceId: string;
  objectId: string;
  children: ReactNode;
}) {
  const controls = useBlockTools(workspaceId, objectId);
  return <BlockToolsContext.Provider value={{ ...controls, status, retry }}>{children}</BlockToolsContext.Provider>;
}

const preserveSelection = (event: React.MouseEvent) => event.preventDefault();

function BlockAction({ label, icon: Icon, disabled, onClick }: {
  label: string;
  icon: LucideIcon;
  disabled?: boolean;
  onClick: () => void;
}) {
  return <Button variant="ghost" iconOnly title={label} aria-label={label} disabled={disabled} onClick={onClick}>
    <Icon aria-hidden="true" />
  </Button>;
}

function BlockActions({ controls, target }: { controls: BlockTools; target: NodeKey }) {
  return (
    <div className="body-tools" role="toolbar" aria-label="正文工具" onMouseDown={preserveSelection}>
      <BlockAction label="上移區塊" icon={ArrowUp} onClick={() => controls.move(-1, target)} />
      <BlockAction label="下移區塊" icon={ArrowDown} onClick={() => controls.move(1, target)} />
      <BlockAction label="複製區塊" icon={Copy} onClick={() => controls.copy(target)} />
      <BlockAction label="複製區塊 ID" icon={Fingerprint} onClick={() => controls.copyId(target)} />
      <BlockAction label="複製區塊連結" icon={Link2} onClick={() => void controls.copyLink(target)} />
      <BlockAction label="貼上區塊" icon={ClipboardPaste} disabled={!controls.hasCopy} onClick={() => controls.paste(target)} />
      <BlockAction label="復原" icon={Undo2} disabled={!controls.canUndo} onClick={controls.undo} />
      <BlockAction label="重做" icon={Redo2} disabled={!controls.canRedo} onClick={controls.redo} />
    </div>
  );
}

export function InlineBlockTools({ nodeKey }: { nodeKey: NodeKey }) {
  const controls = useContext(BlockToolsContext);
  if (!controls) return null;
  return <>
    <BlockActions controls={controls} target={nodeKey} />
    <BodySyncIndicator status={controls.status} retry={controls.retry} inline />
  </>;
}

export function useBodyBlockTools() {
  const controls = useContext(BlockToolsContext);
  if (!controls) throw new Error("Block tools are unavailable outside the document editor.");
  return controls;
}

export function BodyEditorStatus() {
  const { status, retry, clipboardNotice } = useBodyBlockTools();
  return <>
    <BodySyncIndicator status={status} retry={retry} visuallyHidden={status.state !== "error"} />
    <span className="visually-hidden" role="status">{clipboardNotice}</span>
  </>;
}

export const tableActions = [
  { label: "新增列", action: () => { $insertTableRowAtSelection(); } },
  { label: "刪除列", action: $deleteTableRowAtSelection },
  { label: "新增欄", action: () => { $insertTableColumnAtSelection(); } },
  { label: "刪除欄", action: $deleteTableColumnAtSelection },
];
