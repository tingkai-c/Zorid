import { ApiError, type Session } from "@zorid/core";
import { bodyNodes } from "@zorid/core/body";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { CheckListPlugin } from "@lexical/react/LexicalCheckListPlugin";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { ListPlugin } from "@lexical/react/LexicalListPlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { TablePlugin } from "@lexical/react/LexicalTablePlugin";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../ui/button";
import { InlineViewDecorators } from "../inline-view";
import { openDocumentSync, type DocumentSyncSession } from "../sync/document";
import {
  BodyBlockToolsProvider, BodyEditorStatus, BodySyncIndicator, bodyNamespace,
} from "./block-tools";
import { BlockSelectionProvider } from "./block-selection";
import { BodyBlockGutter } from "./block-gutter";
import { BodyCollaboration } from "./collaboration";
import { ColumnResizePlugin } from "./column-resize";
import { BodySlashMenu } from "./slash-menu";
import { SourceReferenceDecorators } from "./source-reference";
import { TextAnnotations } from "./text-annotations";
import "./body.css";

const editorConfig = {
  namespace: bodyNamespace,
  nodes: bodyNodes,
  editorState: null,
  theme: {
    paragraph: "body-paragraph",
    quote: "body-quote",
    code: "body-code",
    hr: "body-divider",
    list: {
      checklist: "body-checklist",
      listitemChecked: "body-check-checked",
      listitemUnchecked: "body-check-unchecked",
      nested: { listitem: "body-list-nested" },
    },
    tableScrollableWrapper: "body-table-scroll",
    table: "body-table",
    tableCell: "body-table-cell",
    tableCellHeader: "body-table-header",
    tableCellSelected: "body-table-selected",
  },
  onError(error: Error) {
    throw error;
  },
};

interface ObjectEditorProps {
  session: Session;
  objectId: string;
  sourceBlockId?: string;
  requireOnline?: boolean;
}

export function ObjectEditor(props: ObjectEditorProps) {
  return <BodyDocument key={JSON.stringify([props.objectId, props.requireOnline])} {...props} />;
}

function BodyDocument({ session, objectId, sourceBlockId, requireOnline }: ObjectEditorProps) {
  const [sync, setSync] = useState<DocumentSyncSession>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setSync(undefined);
    openDocumentSync({ session, objectId, signal: controller.signal, requireOnline }).then(
      next => {
        if (controller.signal.aborted) next.close();
        else setSync(next);
      },
      failure => {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      },
    );
    return () => controller.abort();
  }, [session, objectId, requireOnline, retry]);

  if (error) {
    return <section className="object-body" aria-label="正文">
      <p data-body-sync="error" role="alert">{error}</p>
      <Button variant="outline" onClick={() => setRetry(attempt => attempt + 1)}>重試</Button>
    </section>;
  }
  if (!sync) {
    return <section className="object-body" aria-label="正文">
      <p data-body-sync="syncing" role="status">載入正文…</p>
    </section>;
  }
  return <ConnectedEditor sync={sync} session={session} objectId={objectId} sourceBlockId={sourceBlockId} />;
}

function BlockSourceTarget({ body, blockId }: { body: HTMLElement; blockId: string }) {
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let target: HTMLElement | null = null;
    function locate() {
      const next = body.querySelector<HTMLElement>(`.body-content [data-block-id="${CSS.escape(blockId)}"]`);
      if (next !== target) {
        target?.removeAttribute("data-source-target");
        target = next;
        target?.setAttribute("data-source-target", "");
        target?.scrollIntoView({ block: "center", behavior: "instant" });
      }
      setMissing(!target);
    }
    const observer = new MutationObserver(locate);
    observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-block-id"] });
    const frame = requestAnimationFrame(locate);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      target?.removeAttribute("data-source-target");
    };
  }, [body, blockId]);

  return missing && <p className="error" role="status">找不到來源區塊。區塊可能已刪除。</p>;
}

function ConnectedEditor({ sync, session, objectId, sourceBlockId }: ObjectEditorProps & { sync: DocumentSyncSession }) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const status = useSyncExternalStore(sync.subscribe, sync.getStatus);
  const denied = status.error instanceof ApiError && [401, 403, 404].includes(status.error.status);
  return (
    <section className="object-body" aria-label="正文" ref={setBody} tabIndex={-1}>
      {denied ? <BodySyncIndicator status={status} /> : <LexicalComposer initialConfig={editorConfig}>
        {body && sourceBlockId && <BlockSourceTarget body={body} blockId={sourceBlockId} />}
        <BlockSelectionProvider host={body}>
          <BodyBlockToolsProvider status={status} retry={sync.retry}
            workspaceId={session.workspaceId} objectId={objectId}>
            <RichTextPlugin
              contentEditable={<ContentEditable className="body-content" aria-label="正文" role="textbox" spellCheck={false} />}
              placeholder={<div className="body-placeholder">撰寫正文，輸入 / 插入區塊</div>}
              ErrorBoundary={LexicalErrorBoundary}
            />
            <BodyCollaboration sync={sync} objectId={objectId} />
            <TextAnnotations />
            <ListPlugin />
            <CheckListPlugin />
            <TablePlugin hasHorizontalScroll />
            <BodyBlockGutter />
            <ColumnResizePlugin />
            <BodyEditorStatus />
            {body && <BodySlashMenu parent={body} />}
            <InlineViewDecorators session={session} />
            <SourceReferenceDecorators session={session} />
          </BodyBlockToolsProvider>
        </BlockSelectionProvider>
      </LexicalComposer>}
    </section>
  );
}
