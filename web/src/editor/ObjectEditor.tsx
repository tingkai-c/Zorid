import { ApiError, type Session } from "@klac/core";
import { bodyNodes } from "@klac/core/body";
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
import { BodySlashMenu } from "./slash-menu";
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

export function ObjectEditor({ session, objectId }: { session: Session; objectId: string }) {
  return <BodyDocument key={objectId} session={session} objectId={objectId} />;
}

function BodyDocument({ session, objectId }: { session: Session; objectId: string }) {
  const [sync, setSync] = useState<DocumentSyncSession>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const { workspaceId, token } = session;

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setSync(undefined);
    openDocumentSync({ session: { workspaceId, token }, objectId, signal: controller.signal }).then(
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
  }, [workspaceId, token, objectId, retry]);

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
  return <ConnectedEditor sync={sync} session={session} objectId={objectId} />;
}

function ConnectedEditor({ sync, session, objectId }: {
  sync: DocumentSyncSession;
  session: Session;
  objectId: string;
}) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const status = useSyncExternalStore(sync.subscribe, sync.getStatus);
  const denied = status.error instanceof ApiError && [401, 403, 404].includes(status.error.status);
  return (
    <section className="object-body" aria-label="正文" ref={setBody} tabIndex={-1}>
      {denied ? <BodySyncIndicator status={status} /> : <LexicalComposer initialConfig={editorConfig}>
        <BlockSelectionProvider host={body}>
          <BodyBlockToolsProvider status={status} retry={sync.retry}>
            <RichTextPlugin
              contentEditable={<ContentEditable className="body-content" aria-label="正文" role="textbox" spellCheck={false} />}
              placeholder={<div className="body-placeholder">撰寫正文，輸入 / 插入區塊</div>}
              ErrorBoundary={LexicalErrorBoundary}
            />
            <BodyCollaboration sync={sync} objectId={objectId} />
            <ListPlugin />
            <CheckListPlugin />
            <TablePlugin hasHorizontalScroll />
            <BodyBlockGutter />
            <BodyEditorStatus />
            {body && <BodySlashMenu parent={body} />}
            <InlineViewDecorators session={session} />
          </BodyBlockToolsProvider>
        </BlockSelectionProvider>
      </LexicalComposer>}
    </section>
  );
}
