import { SourceNode, $isSourceNode } from "./source-node";
import { InlineViewNode, $isInlineViewNode } from "./inline-view";
import { $isCodeNode, CodeNode } from "@lexical/code";
import { $isHorizontalRuleNode, HorizontalRuleNode } from "@lexical/extension";
import {
  $isTableCellNode, $isTableNode, $isTableRowNode, TableCellNode, TableNode, TableRowNode,
} from "@lexical/table";
import { $isListItemNode, $isListNode, ListItemNode, ListNode } from "@lexical/list";
import { $isHeadingNode, $isQuoteNode, HeadingNode, QuoteNode } from "@lexical/rich-text";
import {
  $applyNodeReplacement,
  $getState,
  $isParagraphNode,
  $setState,
  createState,
  ElementNode,
  type LexicalNode,
  type NodeKey,
  type SerializedElementNode,
  type Spread,
  $createParagraphNode,
} from "lexical";

const blockIdState = createState("blockId", {
  resetOnCopyNode: true,
  parse: (value) => typeof value === "string" ? value : "",
});

type SerializedBlockGroup = Spread<{ type: "block-group" }, SerializedElementNode>;

export class BlockGroupNode extends ElementNode {
  static getType(): string {
    return "block-group";
  }

  static clone(node: BlockGroupNode): BlockGroupNode {
    return new BlockGroupNode(node.__key);
  }

  constructor(key?: NodeKey) {
    super(key);
  }

  static importJSON(json: SerializedBlockGroup): BlockGroupNode {
    return $createBlockGroup().updateFromJSON(json);
  }

  createDOM(): HTMLElement {
    const element = document.createElement("div");
    element.className = "body-block-group";
    return element;
  }

  updateDOM(): false {
    return false;
  }

  canBeEmpty(): false {
    return false;
  }
}

export const bodyNodes = [
  HeadingNode, QuoteNode, ListNode, ListItemNode, BlockGroupNode, CodeNode, HorizontalRuleNode,
  TableNode, TableRowNode, TableCellNode, InlineViewNode, SourceNode,
];

export function $createBlockGroup(): BlockGroupNode {
  return $applyNodeReplacement(new BlockGroupNode());
}

export function $isBlockGroup(node: LexicalNode | null | undefined): node is BlockGroupNode {
  return node instanceof BlockGroupNode;
}

export function $isBodyBlock(node: LexicalNode | null | undefined): node is ElementNode | HorizontalRuleNode | InlineViewNode | SourceNode {
  return $isParagraphNode(node) || $isQuoteNode(node) || $isListNode(node) ||
    $isListItemNode(node) || $isBlockGroup(node) || $isHeadingNode(node) ||
    $isCodeNode(node) || $isHorizontalRuleNode(node) || $isTableNode(node) ||
    $isTableRowNode(node) || $isTableCellNode(node) || $isInlineViewNode(node) || $isSourceNode(node);
}

export function $getBlockId(node: LexicalNode): string | null {
  return $getState(node, blockIdState) || null;
}

export function $renewBlockId(node: LexicalNode): string {
  const id = crypto.randomUUID();
  $setState(node, blockIdState, id);
  return id;
}

export function $ensureBlockId(node: LexicalNode): string {
  return $getBlockId(node) ?? $renewBlockId(node);
}

export function $setBlockId(node: LexicalNode, id: string): void {
  $setState(node, blockIdState, id);
}

export function $createBodyParagraph() {
  const node = $createParagraphNode();
  $ensureBlockId(node);
  return node;
}

// Lexical joins adjacent lists of the same type. A paragraph between explicit
// list blocks keeps each subtree addressable by its own block ID.
export function $preserveAdjacentListBlocks(node: LexicalNode): void {
  if (!$isListNode(node)) return;
  const before = node.getPreviousSibling();
  const after = node.getNextSibling();
  if ($isListNode(before) && before.getListType() === node.getListType()) {
    node.insertBefore($createBodyParagraph());
  }
  if ($isListNode(after) && after.getListType() === node.getListType()) {
    node.insertAfter($createBodyParagraph());
  }
}
