import { expect, test } from "bun:test";
import { parseSource, sourceHref, type SourceRef } from "./source";
const objectId = "fd966211-622b-42f5-8034-ca2c4d026386";
const target = "118ae8db-ee54-4f0b-b77b-d03cb5bc5e98";
const object = { workspaceId: "研究 + lab", objectId };
test("addresses survive copying and preserve exact workspace, file version, page or block", () => {
  for (const ref of [object, { ...object, versionId: target, page: 3 }, { ...object, blockId: target }]) {
    expect(parseSource(new URL(sourceHref(ref), "https://zorid.test").href, "https://zorid.test")).toEqual(ref);
  }
});
test("invalid or ambiguous locators never resolve to a different source", () => {
  const url = sourceHref(object);
  for (const suffix of ["&page=3", "&page=0", "&version=", "&block=word", "&object="+target,
    "&block="+target+"&version="+target, "&version="+target+"&page=1.5"]) {
    expect(parseSource(url + suffix)).toBeNull();
  }
  expect(parseSource("https://unrelated.example" + url)).toBeNull();
  expect(() => sourceHref({ ...object, page: 3 } as SourceRef)).toThrow();
});

test("source blocks preserve their own identity and address through serialization", async () => {
  const { $createSourceNode, $isSourceNode } = await import("./source-node");
  const { $ensureBlockId, $getBlockId, bodyNodes } = await import("./body");
  const { createEditor, $getRoot } = await import("lexical");
  const editor = createEditor({ nodes: bodyNodes, onError(error) { throw error; } });
  const ref = { ...object, blockId: target };
  let id: string;
  editor.update(() => {
    const block = $createSourceNode(null);
    id = $ensureBlockId(block);
    $getRoot().append(block.setSource(ref));
  }, { discrete: true });
  const saved = editor.parseEditorState(JSON.stringify(editor.getEditorState().toJSON()));
  saved.read(() => {
    const block = $getRoot().getFirstChild();
    if (!$isSourceNode(block)) throw new Error("Source node lost during serialization");
    expect($getBlockId(block)).toBe(id);
    expect(block.getSource()).toEqual(ref);
    expect(block.getTextContent()).toBe(sourceHref(ref));
  });
});
