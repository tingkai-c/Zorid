import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  createUndoManager,
  createYjsBinding,
  syncLexicalUpdateToYjs,
  syncYjsChangesToLexical,
  type Provider,
} from "@lexical/yjs";
import { $createBodyParagraph, $ensureBlockId, bodyNodes } from "@klac/core/body";
import {
  $getRoot,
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
} from "lexical";
import { useLayoutEffect } from "react";
import type { DocumentSyncSession } from "../sync/document";
import { UndoManager, type Transaction, type XmlText, type YEvent } from "yjs";

export const bodyUndoManagers = new WeakMap<LexicalEditor, UndoManager>();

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

    const unregister = mergeRegister(
      ...[ParagraphNode, ...bodyNodes].map(Node => editor.registerNodeTransform(Node, $ensureBlockId)),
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
        undo.undo();
        return true;
      }, COMMAND_PRIORITY_EDITOR),
      editor.registerCommand(REDO_COMMAND, () => {
        undo.redo();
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
        syncLexicalUpdateToYjs(
          binding, provider, update.prevEditorState, update.editorState, update.dirtyElements,
          update.dirtyLeaves, update.normalizedNodes, update.tags,
        );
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
      undo.destroy();
      root.destroy(binding);
    };
  }, [doc, editor, objectId, sync]);

  return null;
}
