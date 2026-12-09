import { $createBodyParagraph, $ensureBlockId, $getBlockId, $isBlockGroup, $isBodyBlock, $isColumn, bodyNodes } from "@zorid/core/body";
import type { SourceRef } from "@zorid/core/source";
import { $createSourceNode, $isSourceNode } from "@zorid/core/source-node";
import { createHeadlessEditor } from "@lexical/headless";
import { $createListItemNode, $isListNode, registerList } from "@lexical/list";
import { createYjsBinding, syncLexicalUpdateToYjs, type Provider } from "@lexical/yjs";
import { $createLineBreakNode, $createTextNode, $getRoot, $isElementNode, $isRootNode, $isTextNode, COLLABORATION_TAG, type ElementNode, type LexicalNode } from "lexical";
import * as Y from "yjs";

type BlockEdit = {
  operation: "replace" | "append" | "insertAfter";
  text: string;
  expectedText?: string;
} | { operation: "appendSource"; source: SourceRef; expectedText?: string };

type Request =
  | { operation: "validate"; update: string }
  | { operation: "merge"; updates: string[] }
  | { operation: "list"; updates: string[] }
  | { operation: "index"; updates: string[] }
  | { operation: "read"; updates: string[]; blockId: string }
  | { operation: "edit"; updates: string[]; blockId?: string; edit: BlockEdit };

type Block = { id: string; type: string; text: string; source?: SourceRef };
type ListedBlock = Block & { depth: number };
type Result = { block?: Block; items?: ListedBlock[]; update?: string; error?: { code: string; message: string } };
const textBlockTypes = new Set(["paragraph", "quote", "heading", "code", "listitem"]);

class DocumentError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function encode(update: Uint8Array): string {
  return Buffer.from(update).toString("base64");
}

function decode(update: string): Uint8Array {
  const bytes = Buffer.from(update, "base64");
  if (encode(bytes) !== update) {
    throw new DocumentError("invalid_document_update", "Update must use standard base64");
  }
  return bytes;
}

function* $blocks(parent: ElementNode, depth = 0): Generator<{ node: LexicalNode; depth: number }> {
  for (const child of parent.getChildren()) {
    const semanticBlock = $isBodyBlock(child);
    if (semanticBlock && $getBlockId(child)) yield { node: child, depth };
    if ($isElementNode(child)) {
      yield* $blocks(child, semanticBlock ? depth + 1 : depth);
    }
  }
}

function $findBlock(id: string): LexicalNode | undefined {
  for (const { node } of $blocks($getRoot())) {
    if ($getBlockId(node) === id) return node;
  }
}

function $describeBlock(block: LexicalNode): Block {
  const id = $getBlockId(block);
  if (!id) throw new Error("Block is missing its persistent ID");
  const source = $isSourceNode(block) ? block.getSource() : null;
  return { id, type: block.getType(), text: block.getTextContent(), ...(source && { source }) };
}

function $appendText(block: ElementNode, text: string) {
  const lines = text.split("\n");
  const firstLine = lines[0];
  const last = block.getLastChild();
  if (firstLine) {
    if ($isTextNode(last) && last.isSimpleText()) {
      last.spliceText(last.getTextContentSize(), 0, firstLine);
    } else {
      block.append($createTextNode(firstLine));
    }
  }
  for (const line of lines.slice(1)) {
    block.append($createLineBreakNode());
    if (line) block.append($createTextNode(line));
  }
}

function $appendSource(block: LexicalNode | undefined, edit: Extract<BlockEdit, { operation: "appendSource" }>) {
  if (edit.expectedText !== undefined && edit.expectedText !== block?.getTextContent()) {
    throw new DocumentError("block_conflict", "The block text changed. Read it again before retrying");
  }
  const source = $createSourceNode(edit.source);
  $ensureBlockId(source);
  if (!block) {
    $getRoot().append(source);
    return source;
  }
  // Lists contain list items, so place a source after the enclosing list.
  let anchor = block;
  let parent = anchor.getParent();
  while ($isListNode(parent) || parent?.getType() === "listitem") {
    anchor = parent;
    parent = anchor.getParent();
  }
  if (!$isRootNode(parent) && !$isBlockGroup(parent) && !$isColumn(parent) && parent?.getType() !== "tablecell") {
    throw new DocumentError("invalid_block_edit", "This block cannot have a source inserted after it");
  }
  anchor.insertAfter(source);
  return source;
}

function $editBlock(block: LexicalNode, edit: Exclude<BlockEdit, { operation: "appendSource" }>) {
  if (typeof edit.text !== "string" ||
      (edit.expectedText !== undefined && typeof edit.expectedText !== "string")) {
    throw new DocumentError("invalid_block_edit", "Block edit text must be a string");
  }
  if (edit.operation === "replace" && edit.expectedText === undefined) {
    throw new DocumentError("invalid_block_edit", "Replace requires expectedText");
  }
  if (edit.expectedText !== undefined && edit.expectedText !== block.getTextContent()) {
    throw new DocumentError("block_conflict", "The block text changed. Read it again before retrying");
  }
  if (edit.operation === "insertAfter") {
    const parent = block.getParent();
    if (!$isListNode(parent) && !$isRootNode(parent) && !$isBlockGroup(parent) && !$isColumn(parent) && parent?.getType() !== "tablecell") {
      throw new DocumentError("invalid_block_edit", "This block cannot have a sibling inserted");
    }
    const sibling = $isListNode(parent)
      ? $createListItemNode(parent.getListType() === "check" ? false : undefined)
      : $createBodyParagraph();
    $ensureBlockId(sibling);
    $appendText(sibling, edit.text);
    block.insertAfter(sibling);
    return sibling;
  }
  if ((edit.operation !== "replace" && edit.operation !== "append") ||
      !$isElementNode(block) || !textBlockTypes.has(block.getType()) ||
      block.getChildren().some((child) => $isElementNode(child) && !child.isInline())) {
    throw new DocumentError("invalid_block_edit", "Choose a block with inline content to edit its text");
  }
  if (edit.operation === "replace") {
    if (edit.text === edit.expectedText) return block;
    const first = block.getFirstChild();
    if (block.getChildrenSize() === 1 && $isTextNode(first) && first.isSimpleText() && !edit.text.includes("\n")) {
      first.setTextContent(edit.text);
      return block;
    }
    block.clear();
  }
  $appendText(block, edit.text);
  return block;
}

// The same Lexical binding as the browser maps server-side operations onto the
// restored document. This provider has no presence, cursors or transport.
const noOp = () => {};
const provider: Provider = {
  awareness: {
    getLocalState: () => null,
    getStates: () => new Map(),
    off: noOp,
    on: noOp,
    setLocalState: noOp,
    setLocalStateField: noOp,
  },
  connect: noOp,
  disconnect: noOp,
  on: noOp,
  off: noOp,
};

function operateOnBody(doc: Y.Doc, request: Extract<Request, { operation: "list" | "index" | "read" | "edit" }>): Result {
  const editor = createHeadlessEditor({
    namespace: "KlacBody",
    nodes: bodyNodes,
    onError: (error) => { throw error; },
  });
  const binding = createYjsBinding({ editor, id: "document", doc, docMap: new Map([["document", doc]]) });
  const root = binding.root;
  if (request.updates.length) Y.applyUpdate(doc, Y.mergeUpdates(request.updates.map(decode)));
  editor.update(() => {
    root.syncPropertiesFromYjs(binding, null);
    root.applyChildrenYjsDelta(binding, root.getSharedType().toDelta());
    root.syncChildrenFromYjs(binding);
  }, { discrete: true, skipTransforms: true, tag: COLLABORATION_TAG });

  if (request.operation === "list") {
    return editor.read(() => ({
      items: Array.from($blocks($getRoot()), ({ node, depth }) => ({ ...$describeBlock(node), depth })),
    }));
  }
  if (request.operation === "index") {
    return editor.read(() => {
      const items: ListedBlock[] = [];
      for (const { node, depth } of $blocks($getRoot())) {
        if (!$isElementNode(node) || !textBlockTypes.has(node.getType())) continue;
        const text = node.getChildren().filter(child => !$isBodyBlock(child))
          .map(child => child.getTextContent()).join("").trim();
        if (text) items.push({ id: $getBlockId(node)!, type: node.getType(), text, depth });
      }
      return { items };
    });
  }
  if (request.operation === "read") {
    return editor.read(() => {
      const block = $findBlock(request.blockId);
      if (!block) throw new DocumentError("block_not_found", "Block does not exist in this document");
      return { block: $describeBlock(block) };
    });
  }

  const updates: Uint8Array[] = [];
  doc.on("update", (update) => updates.push(update));
  registerList(editor);
  editor.registerUpdateListener(({ prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags }) => {
    syncLexicalUpdateToYjs(binding, provider, prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags);
  });
  let block: Block | undefined;
  editor.update(() => {
    const target = request.blockId ? $findBlock(request.blockId) : undefined;
    if (request.edit.operation === "appendSource") {
      if (request.blockId && !target) throw new DocumentError("block_not_found", "Block does not exist in this document");
      block = $describeBlock($appendSource(target, request.edit));
      return;
    }
    if (!target) throw new DocumentError("block_not_found", "Block does not exist in this document");
    block = $describeBlock($editBlock(target, request.edit));
  }, { discrete: true });
  if (!block) throw new Error("Lexical did not commit the block edit");
  return { block, update: encode(Y.mergeUpdates(updates)) };
}

export function processDocument(request: Request): Result {
  const doc = new Y.Doc();
  try {
    switch (request.operation) {
      case "validate":
        try {
          const update = decode(request.update);
          Y.decodeUpdate(update);
          Y.applyUpdate(doc, update);
          return {};
        } catch {
          throw new DocumentError("invalid_document_update", "Update is not a valid Yjs update");
        }
      case "merge":
        // Merge encoded updates so structs waiting on a dependency stay in the checkpoint.
        return { update: encode(Y.mergeUpdates(request.updates.map(decode))) };
      case "list":
      case "index":
      case "read":
      case "edit":
        return operateOnBody(doc, request);
    }
  } catch (error) {
    if (error instanceof DocumentError) return { error: { code: error.code, message: error.message } };
    throw error;
  } finally {
    doc.destroy();
  }
}

if (import.meta.main) {
  const input = await Bun.stdin.json() as Request;
  console.log(JSON.stringify(processDocument(input)));
}
