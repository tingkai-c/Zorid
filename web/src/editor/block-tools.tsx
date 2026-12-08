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
import { InlineViewNode } from "@klac/core/inline-view";
import {
  $createBlockGroup,
  $getBlockId,
  $isBlockGroup,
  $isBodyBlock,
  $preserveAdjacentListBlocks,
  $renewBlockId,
  bodyNodes,
} from "@klac/core/body";
import {
  $addUpdateTag,
  $createNodeSelection,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getSelection,
  $isElementNode,
  $isNodeSelection,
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
  UNDO_COMMAND,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import {
  ArrowDown, ArrowUp, ChevronDown, ClipboardPaste, Copy, Fingerprint,
  IndentDecrease, IndentIncrease, Redo2, Undo2, type LucideIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import type { DocumentSyncStatus } from "../sync/document";
import { bodyUndoManagers } from "./collaboration";

const clipboardType = "application/x-lexical-editor";
export const bodyNamespace = "KlacBody";

type BlockClipboard = { namespace: string; nodes: BaseSerializedNode[]; wholeBlock?: true };
let copiedBlock: BlockClipboard | undefined;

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
  return $isBodyBlock(top) ? top : null;
}

function $indentNode(anchor: LexicalNode, outdent: boolean) {
  let node: LexicalNode | null = anchor;
  while (node && !$isRootNode(node)) {
    const parent: LexicalNode | null = node.getParent();
    if ($isListItemNode(node) || $isTableCellNode(node) || $isCodeNode(node)) return false;
    if ($isBodyBlock(node) && ($isRootNode(parent) || $isBlockGroup(parent))) {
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

function useBlockTools() {
  const [editor] = useLexicalComposerContext();
  const [hasBlock, setHasBlock] = useState(false);
  const [hasTableCell, setHasTableCell] = useState(false);
  const [hasInlineView, setHasInlineView] = useState(false);
  const [hasCopy, setHasCopy] = useState(Boolean(copiedBlock));
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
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

    const inlineViews = new Set<NodeKey>();
    const unregister = mergeRegister(
      editor.registerMutationListener(InlineViewNode, changes => {
        for (const [key, mutation] of changes) {
          if (mutation === "destroyed") inlineViews.delete(key);
          else inlineViews.add(key);
        }
        setHasInlineView(inlineViews.size > 0);
      }),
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
          setHasBlock(Boolean($topBlock(node)));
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

  function $anchor(target?: NodeKey) {
    if (target) return $getNodeByKey(target);
    return $activeNode() ?? (lastNode.current ? $getNodeByKey(lastNode.current) : null);
  }

  function withAnchor(action: (anchor: LexicalNode) => void, target?: NodeKey) {
    editor.update(() => {
      const anchor = $anchor(target);
      if (!anchor) return;
      $addUpdateTag(HISTORY_PUSH_TAG);
      action(anchor);
    });
    if (!target) editor.focus();
  }

  function move(direction: -1 | 1, target?: NodeKey) {
    withAnchor(anchor => {
      const block = $topBlock(anchor);
      if (!block) return;
      if (direction < 0) block.getPreviousSibling()?.insertBefore(block);
      else block.getNextSibling()?.insertAfter(block);
      $preserveAdjacentListBlocks(block);
    }, target);
  }

  function copy(target?: NodeKey) {
    editor.read(() => {
      const anchor = $anchor(target);
      const block = anchor && $topBlock(anchor);
      if (!block) return;
      copiedBlock = { namespace: bodyNamespace, nodes: [$serializeTree(block)], wholeBlock: true };
      setHasCopy(true);
      void copyToClipboard(editor, null, {
        [clipboardType]: JSON.stringify(copiedBlock),
        "text/plain": block.getTextContent(),
      });
    });
  }

  function copyId(target?: NodeKey) {
    const id = editor.read(() => {
      let node = $anchor(target);
      while (node && !$isBodyBlock(node)) node = node.getParent();
      return node ? $getBlockId(node) : null;
    });
    if (id) void navigator.clipboard?.writeText(id).catch(() => undefined);
  }

  function paste(target?: NodeKey) {
    withAnchor(anchor => {
      const block = $topBlock(anchor);
      if (!block || !copiedBlock) return;
      const [copy] = $generateNodesFromSerializedNodes(copiedBlock.nodes);
      $renewTree(copy);
      block.insertAfter(copy);
      $preserveAdjacentListBlocks(copy);
      if (!target) $selectBlock(copy);
    }, target);
  }

  function indent(outdent: boolean) {
    withAnchor(anchor => {
      if ($indentNode(anchor, outdent)) return;
      if (!$findCellNode(anchor)) {
        editor.dispatchCommand(outdent ? OUTDENT_CONTENT_COMMAND : INDENT_CONTENT_COMMAND, undefined);
      }
    });
  }

  function inTable(action: () => void) {
    withAnchor(anchor => {
      const cell = $findCellNode(anchor);
      if (!cell) return;
      if (!$getSelection()) cell.selectStart();
      action();
    });
  }

  return {
    hasBlock, hasTableCell, hasInlineView, hasCopy, canUndo, canRedo, move, copy, copyId, paste, indent, inTable,
    undo: () => editor.dispatchCommand(UNDO_COMMAND, undefined),
    redo: () => editor.dispatchCommand(REDO_COMMAND, undefined),
  };
}

export function BodyBlockToolsProvider({ status, retry, children }: {
  status: DocumentSyncStatus;
  retry: () => void;
  children: ReactNode;
}) {
  const controls = useBlockTools();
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

function BlockActions({ controls, target, id, hidden }: {
  controls: BlockTools;
  target?: NodeKey;
  id?: string;
  hidden?: boolean;
}) {
  const { hasBlock, hasTableCell, hasCopy, canUndo, canRedo, move, copy, copyId, paste, indent, inTable } = controls;
  const hasTarget = target || hasBlock;
  return (
    <div id={id} className="body-tools" role="toolbar" aria-label="正文工具" hidden={hidden}
      onMouseDown={preserveSelection}>
      <BlockAction label="上移區塊" icon={ArrowUp} disabled={!hasTarget} onClick={() => move(-1, target)} />
      <BlockAction label="下移區塊" icon={ArrowDown} disabled={!hasTarget} onClick={() => move(1, target)} />
      <BlockAction label="複製區塊" icon={Copy} disabled={!hasTarget} onClick={() => copy(target)} />
      <BlockAction label="複製區塊 ID" icon={Fingerprint} disabled={!hasTarget} onClick={() => copyId(target)} />
      <BlockAction label="貼上區塊" icon={ClipboardPaste} disabled={!hasTarget || !hasCopy} onClick={() => paste(target)} />
      {!target && <>
        <BlockAction label="縮排區塊" icon={IndentIncrease} disabled={!hasTarget} onClick={() => indent(false)} />
        <BlockAction label="減少縮排" icon={IndentDecrease} disabled={!hasTarget} onClick={() => indent(true)} />
      </>}
      <BlockAction label="復原" icon={Undo2} disabled={!canUndo} onClick={controls.undo} />
      <BlockAction label="重做" icon={Redo2} disabled={!canRedo} onClick={controls.redo} />
      {!target && hasTableCell && <div className="body-table-tools" role="group" aria-label="表格操作">
        <Button variant="ghost" onClick={() => inTable(() => { $insertTableRowAtSelection(); })}>新增列</Button>
        <Button variant="ghost" onClick={() => inTable($deleteTableRowAtSelection)}>刪除列</Button>
        <Button variant="ghost" onClick={() => inTable(() => { $insertTableColumnAtSelection(); })}>新增欄</Button>
        <Button variant="ghost" onClick={() => inTable($deleteTableColumnAtSelection)}>刪除欄</Button>
      </div>}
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

export function BodyBlockTools() {
  const controls = useContext(BlockToolsContext);
  const [expanded, setExpanded] = useState(false);
  const controlsId = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  if (!controls) return null;
  const { status, retry, hasInlineView } = controls;
  return <>
    <div className={`body-tools-panel${hasInlineView ? " body-tools-contextual" : ""}`} onKeyDown={event => {
      if (event.key === "Escape" && expanded) {
        event.stopPropagation();
        setExpanded(false);
        disclosure.current?.focus();
      }
    }}>
      <Button
        variant="ghost"
        className="body-tools-toggle"
        aria-expanded={expanded}
        aria-controls={controlsId}
        ref={disclosure}
        onMouseDown={preserveSelection}
        onClick={() => setExpanded(open => !open)}
      >區塊操作 <ChevronDown aria-hidden="true" /></Button>
      <BlockActions controls={controls} id={controlsId} hidden={!expanded} />
    </div>
    <BodySyncIndicator status={status} retry={retry} visuallyHidden={hasInlineView} />
  </>;
}
