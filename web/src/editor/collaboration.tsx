import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  createUndoManager,
  createYjsBinding,
  syncLexicalUpdateToYjs,
  syncYjsChangesToLexical,
  type Binding,
  type Provider,
} from "@lexical/yjs";
import {
  $createBodyParagraph, $ensureBlockId, $getBlockId, $normalizeColumn, $normalizeColumnList,
  bodyNodes, ColumnListNode, ColumnNode,
} from "@zorid/core/body";
import {
  $getRoot,
  $isElementNode,
  $parseSerializedNode,
  COLLABORATION_TAG,
  COMMAND_PRIORITY_EDITOR,
  COMPOSITION_END_TAG,
  COMPOSITION_START_TAG,
  FOCUS_COMMAND,
  HISTORY_PUSH_TAG,
  mergeRegister,
  ParagraphNode,
  REDO_COMMAND,
  SKIP_COLLAB_TAG,
  UNDO_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  type SerializedLexicalNode,
} from "lexical";
import { useLayoutEffect } from "react";
import type { DocumentSyncSession } from "../sync/document";
import { UndoManager, type Transaction, type XmlText, type YEvent } from "yjs";

export const bodyUndoManagers = new WeakMap<LexicalEditor, UndoManager>();
export const bodyBindings = new WeakMap<LexicalEditor, Binding>();

export const blockMoveTagPrefix = "klac-block-move:";
const movedBlockIds = Symbol("moved block ids");
const restoreMovedContentTag = "klac-restore-moved-content";

type SerializedBlock = SerializedLexicalNode & { children?: SerializedBlock[] };

function $serializeBlock(node: LexicalNode): SerializedBlock {
  const json = node.exportJSON();
  return $isElementNode(node) ? { ...json, children: node.getChildren().map($serializeBlock) } : json;
}

function $collectMovedBlocks(ids: ReadonlySet<string>, visit: (id: string, node: LexicalNode) => void) {
  function walk(node: LexicalNode) {
    const id = $getBlockId(node);
    if (id && ids.has(id)) visit(id, node);
    else if ($isElementNode(node)) node.getChildren().forEach(walk);
  }
  $getRoot().getChildren().forEach(walk);
}

function $restoreBlockContent(node: LexicalNode, value: SerializedBlock) {
  node.updateFromJSON(value);
  const children = value.children;
  if (!$isElementNode(node) || !children) return;
  const current = node.getChildren();
  if (current.length === children.length && current.every((child, index) => child.getType() === children[index].type)) {
    current.forEach((child, index) => $restoreBlockContent(child, children[index]));
  } else {
    node.clear();
    node.append(...children.map($parseSerializedNode));
  }
}

const provider: Provider = {
  awareness: {
    getLocalState: () => null,
    getStates: () => new Map(),
    on() {},
    off() {},
    setLocalState() {},
    setLocalStateField() {},
  },
  on() {},
  off() {},
  connect() {},
  disconnect() {},
};

export function BodyCollaboration({ sync, objectId }: { sync: DocumentSyncSession; objectId: string }) {
  const [editor] = useLexicalComposerContext();
  const { doc } = sync;

  useLayoutEffect(() => {
    const binding = createYjsBinding({ editor, doc, id: objectId, docMap: new Map([[objectId, doc]]) });
    const { root } = binding;
    const shared = root.getSharedType();
    const undo = createUndoManager(binding, shared);
    const undoCaptureTimeout = undo.captureTimeout;
    let releaseComposition: (() => void) | undefined;
    undo.trackedOrigins.delete(null);
    bodyUndoManagers.set(editor, undo);
    bodyBindings.set(editor, binding);

    // Wire the binding before enabling typing. The sync session already restored the local and
    // server updates, so hydrate Lexical from the current shared tree before observing deltas.
    editor.update(() => {
      root.syncPropertiesFromYjs(binding, null);
      root.applyChildrenYjsDelta(binding, shared.toDelta());
      root.syncChildrenFromYjs(binding);
    }, { discrete: true, skipTransforms: true, tag: COLLABORATION_TAG });

    const onRemoteChange = (events: YEvent<XmlText>[], transaction: Transaction) => {
      if (transaction.origin !== binding) {
        syncYjsChangesToLexical(binding, provider, events, transaction.origin instanceof UndoManager);
      }
    };
    shared.observeDeep(onRemoteChange);

    function changeHistory(direction: "undo" | "redo") {
      const source = direction === "undo" ? undo.undoStack : undo.redoStack;
      const destination = direction === "undo" ? undo.redoStack : undo.undoStack;
      const item = source.at(-1);
      const ids: Set<string> | undefined = item?.meta.get(movedBlockIds);
      if (!ids) {
        undo[direction]();
        return;
      }

      // The binding models a move by recreating its Yjs subtree. Native history
      // restores the old position, but edits received on the newer subtree must
      // follow the block ID. Keep the position and content update in one sync batch.
      const content = new Map<string, SerializedBlock>();
      $collectMovedBlocks(ids, (id, node) => content.set(id, $serializeBlock(node)));
      const release = sync.bufferUpdates();
      let restoreScheduled = false;
      try {
        if (undo[direction]() !== item) return;
        destination.at(-1)?.meta.set(movedBlockIds, ids);
        queueMicrotask(() => {
          try {
            // Commit the binding's historic update before syncing the restored content.
            editor.read(() => {});
            editor.update(() => {
              $collectMovedBlocks(ids, (id, node) => {
                const value = content.get(id);
                if (!value) node.remove();
                else if (value.type === node.getType() && JSON.stringify(value) !== JSON.stringify($serializeBlock(node))) {
                  $restoreBlockContent(node, value);
                }
              });
            }, { discrete: true, tag: restoreMovedContentTag });
          } finally {
            release();
          }
        });
        restoreScheduled = true;
      } finally {
        if (!restoreScheduled) release();
      }
    }

    const unregister = mergeRegister(
      ...[ParagraphNode, ...bodyNodes].map(Node => editor.registerNodeTransform(Node, $ensureBlockId)),
      editor.registerNodeTransform(ColumnListNode, $normalizeColumnList),
      editor.registerNodeTransform(ColumnNode, $normalizeColumn),
      editor.registerCommand(FOCUS_COMMAND, () => {
        if ($getRoot().isEmpty()) {
          binding.isBootstrapping = true;
          $getRoot().append($createBodyParagraph()).selectStart();
          // The enclosing focus dispatch commits after command handlers return.
          queueMicrotask(() => { binding.isBootstrapping = false; });
        }
        return false;
      }, COMMAND_PRIORITY_EDITOR),
      editor.registerCommand(UNDO_COMMAND, () => {
        changeHistory("undo");
        return true;
      }, COMMAND_PRIORITY_EDITOR),
      editor.registerCommand(REDO_COMMAND, () => {
        changeHistory("redo");
        return true;
      }, COMMAND_PRIORITY_EDITOR),
      editor.registerUpdateListener((update) => {
        if (update.tags.has(SKIP_COLLAB_TAG)) return;
        if (!releaseComposition && (update.tags.has(COMPOSITION_START_TAG) || editor.isComposing())) {
          releaseComposition = sync.bufferUpdates();
          undo.stopCapturing();
          undo.captureTimeout = Infinity;
        }
        const boundary = update.tags.has(HISTORY_PUSH_TAG);
        if (boundary) undo.stopCapturing();
        const preserveMovedContent = update.tags.has(restoreMovedContentTag);
        const previousItem = undo.undoStack.at(-1);
        if (preserveMovedContent) undo.trackedOrigins.delete(binding);
        try {
          syncLexicalUpdateToYjs(
            binding, provider, update.prevEditorState, update.editorState, update.dirtyElements,
            update.dirtyLeaves, update.normalizedNodes, update.tags,
          );
        } finally {
          if (preserveMovedContent) undo.trackedOrigins.add(binding);
        }
        const ids = [...update.tags].filter(tag => tag.startsWith(blockMoveTagPrefix)).map(tag => tag.slice(blockMoveTagPrefix.length));
        const item = undo.undoStack.at(-1);
        if (ids.length && item && item !== previousItem) {
          const remaining = new Set<string>();
          update.editorState.read(() => $collectMovedBlocks(new Set(ids), id => remaining.add(id)));
          item.meta.set(movedBlockIds, remaining);
        }
        if (boundary) undo.stopCapturing();
        if (releaseComposition && update.tags.has(COMPOSITION_END_TAG)) {
          releaseComposition();
          releaseComposition = undefined;
          undo.stopCapturing();
          undo.captureTimeout = undoCaptureTimeout;
        }
      }),
    );

    return () => {
      unregister();
      shared.unobserveDeep(onRemoteChange);
      bodyUndoManagers.delete(editor);
      bodyBindings.delete(editor);
      undo.destroy();
      root.destroy(binding);
    };
  }, [doc, editor, objectId, sync]);

  return null;
}
