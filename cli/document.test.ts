import { expect, test } from "bun:test";
import { $createBlockGroup, $createBodyParagraph, $createColumnList, $isColumn, $setBlockId, bodyNodes } from "@zorid/core/body";
import { createHeadlessEditor } from "@lexical/headless";
import { createBinding, syncLexicalUpdateToYjs, type Provider } from "@lexical/yjs";
import { $createTextNode, $getRoot, $isParagraphNode, $isTextNode } from "lexical";
import * as Y from "yjs";
import { processDocument } from "./document";

const noOp = () => {};
const provider: Provider = {
  awareness: {
    getLocalState: () => null,
    getStates: () => new Map(),
    off: noOp, on: noOp, setLocalState: noOp, setLocalStateField: noOp,
  },
  connect: noOp, disconnect: noOp, on: noOp, off: noOp,
};

function fixture() {
  const doc = new Y.Doc();
  const updates: string[] = [];
  doc.on("update", (update) => updates.push(Buffer.from(update).toString("base64")));
  const editor = createHeadlessEditor({ nodes: bodyNodes });
  const binding = createBinding(editor, provider, "object", doc, new Map([["object", doc]]));
  editor.registerUpdateListener(({ prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags }) => {
    syncLexicalUpdateToYjs(binding, provider, prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags);
  });
  editor.update(() => {
    for (const [id, text] of [["first", "前文"], ["second", "後文"]]) {
      const block = $createBodyParagraph();
      $setBlockId(block, id);
      block.append($createTextNode(text));
      $getRoot().append(block);
    }
  }, { discrete: true });
  return { doc, updates, editor, binding };
}

test("agent checks current text and returns an update that preserves the target ID", () => {
  const { doc, updates } = fixture();
  expect(processDocument({ operation: "read", updates, blockId: "second" })).toEqual({
    block: { id: "second", type: "paragraph", text: "後文" },
  });
  const stale = processDocument({
    operation: "edit", updates, blockId: "second",
    edit: { operation: "replace", expectedText: "前文", text: "摘要" },
  });
  expect(stale).toMatchObject({ error: { code: "block_conflict" } });
  const replacement = processDocument({
    operation: "edit", updates, blockId: "second",
    edit: { operation: "replace", expectedText: "後文", text: "摘要\n內容" },
  });
  expect(replacement).toMatchObject({ block: { id: "second", text: "摘要\n內容" } });
  if (!replacement.update) throw new Error("Expected an agent Yjs update");
  expect(processDocument({
    operation: "read", updates: [...updates, replacement.update], blockId: "second",
  })).toMatchObject({ block: { id: "second", text: "摘要\n內容" } });
  doc.destroy();
});

test("agent discovers persisted blocks in document order with nested depths", () => {
  expect(processDocument({ operation: "list", updates: [] })).toEqual({ items: [] });
  const { doc, updates, editor } = fixture();
  editor.update(() => {
    const group = $createBlockGroup();
    const nested = $createBodyParagraph();
    $setBlockId(group, "group");
    $setBlockId(nested, "nested");
    nested.append($createTextNode("巢狀"));
    group.append(nested);
    $getRoot().append(group);
  }, { discrete: true });
  expect(processDocument({ operation: "list", updates })).toEqual({
    items: [
      { id: "first", type: "paragraph", text: "前文", depth: 0 },
      { id: "second", type: "paragraph", text: "後文", depth: 0 },
      { id: "group", type: "block-group", text: "巢狀", depth: 0 },
      { id: "nested", type: "paragraph", text: "巢狀", depth: 1 },
    ],
  });
  doc.destroy();
});

test("agent can cite a pinned PDF page in an empty note", () => {
  const source = {
    workspaceId: "demo",
    objectId: "11111111-1111-4111-8111-111111111111",
    versionId: "22222222-2222-4222-8222-222222222222",
    page: 3,
  };
  const inserted = processDocument({ operation: "edit", updates: [], edit: { operation: "appendSource", source } });
  expect(inserted.block).toMatchObject({ type: "source", source });
  if (!inserted.update || !inserted.block) throw new Error("Expected a new source block and Yjs update");
  const updates = [inserted.update];
  expect(processDocument({ operation: "read", updates, blockId: inserted.block.id })).toEqual({ block: inserted.block });
  expect(processDocument({ operation: "list", updates })).toEqual({ items: [{ ...inserted.block, depth: 0 }] });
});

test("column blocks keep their IDs, reading order, and search results through agent edits", () => {
  const { doc, updates, editor } = fixture();
  editor.update(() => {
    const row = $createColumnList(2);
    $setBlockId(row, "columns");
    for (const [index, column] of row.getChildren().entries()) {
      if (!$isColumn(column)) throw new Error("Expected a column");
      $setBlockId(column, `column-${index}`);
      column.setWidth(index + 1);
      const paragraph = column.getFirstChild();
      if (!$isParagraphNode(paragraph)) throw new Error("Expected a paragraph");
      $setBlockId(paragraph, `inside-${index}`);
      paragraph.append($createTextNode(index ? "右欄" : "左欄"));
    }
    $getRoot().append(row);
  }, { discrete: true });

  const inserted = processDocument({
    operation: "edit", updates, blockId: "inside-0",
    edit: { operation: "insertAfter", expectedText: "左欄", text: "左欄續行" },
  });
  if (!inserted.block || !inserted.update) throw new Error("Expected a new block and a Yjs update");
  const edited = [...updates, inserted.update];
  expect(processDocument({ operation: "list", updates: edited }).items?.slice(2).map(
    ({ id, type, depth }) => ({ id, type, depth }),
  )).toEqual([
    { id: "columns", type: "column-list", depth: 0 },
    { id: "column-0", type: "column", depth: 1 },
    { id: "inside-0", type: "paragraph", depth: 2 },
    { id: inserted.block.id, type: "paragraph", depth: 2 },
    { id: "column-1", type: "column", depth: 1 },
    { id: "inside-1", type: "paragraph", depth: 2 },
  ]);
  expect(processDocument({ operation: "index", updates: edited }).items?.slice(2).map(({ text }) => text))
    .toEqual(["左欄", "左欄續行", "右欄"]);
  doc.destroy();
});

test("agent update survives the live editor undoing its own change", () => {
  const { doc, updates, editor, binding } = fixture();
  const undo = new Y.UndoManager(binding.root.getSharedType(), { trackedOrigins: new Set([binding]) });
  const insert = processDocument({
    operation: "edit", updates, blockId: "second",
    edit: { operation: "insertAfter", text: "摘要" },
  });
  expect(insert).toMatchObject({ block: { type: "paragraph", text: "摘要" } });
  if (!insert.update || !insert.block) throw new Error("Expected a new block and a Yjs update");
  editor.update(() => {
    const text = $getRoot().getFirstDescendant();
    if (!$isTextNode(text)) throw new Error("Expected live user text");
    text.spliceText(0, 0, "本機");
  }, { discrete: true });
  Y.applyUpdate(doc, Buffer.from(insert.update, "base64"), "remote-agent");
  expect(processDocument({ operation: "read", updates, blockId: "first" })).toMatchObject({
    block: { text: "本機前文" },
  });
  undo.undo();
  expect(processDocument({ operation: "read", updates, blockId: "first" })).toMatchObject({
    block: { text: "前文" },
  });
  expect(processDocument({ operation: "read", updates, blockId: insert.block.id })).toMatchObject({
    block: { text: "摘要" },
  });
  undo.destroy();
  doc.destroy();
});
