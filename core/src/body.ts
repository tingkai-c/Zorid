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
  $isRootNode,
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

const columnWidthState = createState("width", {
  parse: (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1,
});

export const maxBodyColumns = 5;

export class ColumnListNode extends ElementNode {
  static getType() {
    return "column-list";
  }

  static clone(node: ColumnListNode) {
    return new ColumnListNode(node.__key);
  }

  static importJSON(json: SerializedElementNode) {
    return $createColumnList().updateFromJSON(json);
  }

  createDOM(): HTMLElement {
    const element = document.createElement("div");
    element.className = "body-column-list";
    element.setAttribute("data-column-list", "");
    return element;
  }

  updateDOM(): false {
    return false;
  }
}

export class ColumnNode extends ElementNode {
  static getType() {
    return "column";
  }

  static clone(node: ColumnNode) {
    return new ColumnNode(node.__key);
  }

  static importJSON(json: SerializedElementNode) {
    return $applyNodeReplacement(new ColumnNode()).updateFromJSON(json);
  }

  isShadowRoot(): true {
    return true;
  }

  getWidth(): number {
    return $getState(this, columnWidthState);
  }

  setWidth(weight: number): this {
    return $setState(this, columnWidthState, columnWidthState.parse(weight));
  }

  createDOM(): HTMLElement {
    const element = document.createElement("div");
    element.className = "body-column";
    element.setAttribute("data-column", "");
    element.style.setProperty("--column-weight", String(this.getWidth()));
    return element;
  }

  updateDOM(previous: ColumnNode, element: HTMLElement): false {
    const weight = this.getWidth();
    if (weight !== $getState(previous, columnWidthState, "direct")) {
      element.style.setProperty("--column-weight", String(weight));
    }
    return false;
  }
}

export function $createColumn(): ColumnNode {
  return $applyNodeReplacement(new ColumnNode()).append($createBodyParagraph());
}

export function $createColumnList(count = 0): ColumnListNode {
  return $applyNodeReplacement(new ColumnListNode()).append(
    ...Array.from({ length: count }, () => $createColumn()),
  );
}

export function $isColumnList(node: LexicalNode | null | undefined): node is ColumnListNode {
  return node instanceof ColumnListNode;
}

export function $isColumn(node: LexicalNode | null | undefined): node is ColumnNode {
  return node instanceof ColumnNode;
}

export function $normalizeColumnList(list: ColumnListNode): void {
  const columns = list.getChildren();
  if ($isRootNode(list.getParent()) && columns.length >= 2 && columns.every($isColumn)) return;

  for (const column of columns) {
    const blocks = $isColumn(column) ? column.getChildren() : [column];
    for (const block of blocks) {
      list.insertBefore(block);
      $preserveAdjacentListBlocks(block);
    }
  }
  list.remove();
}

export function $normalizeColumn(column: ColumnNode): void {
  if ($isColumnList(column.getParent())) {
    if (column.isEmpty()) column.append($createBodyParagraph());
    return;
  }
  for (const block of column.getChildren()) {
    column.insertBefore(block);
    $preserveAdjacentListBlocks(block);
  }
  column.remove();
}

export const bodyNodes = [
  HeadingNode, QuoteNode, ListNode, ListItemNode, BlockGroupNode, ColumnListNode, ColumnNode, CodeNode, HorizontalRuleNode,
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
    $isListItemNode(node) || $isBlockGroup(node) || $isColumnList(node) || $isColumn(node) || $isHeadingNode(node) ||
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
