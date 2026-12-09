import { useRef, useState, type RefObject } from "react";
import { ApiError, operationKey, type PropertyDefinition, type Session, type WorkspaceApi, type WorkspaceObject } from "@zorid/core";
import type { SourceRef } from "@zorid/core/source";
import { Collection } from "./collection";
import { ObjectEditor } from "./editor/ObjectEditor";
import { ObjectFields, ObjectInfo } from "./fields";
import { FileBlockSource, FileOriginal } from "./files";
import { PageIconPicker } from "./page-icon-picker";
import { cachedObject, cacheObject } from "./sync/offline";
import { Button } from "./ui/button";
import { PageComments, PageCommentsToggle } from "./page-comments";
import { ViewPanel } from "./views";

export interface ObjectPageWorkspace {
  api: WorkspaceApi;
  session: Session;
  fields: PropertyDefinition[];
  fieldError: string;
  refreshFields: () => Promise<void>;
  retryFields: () => void;
  open: (item: WorkspaceObject) => void;
}

function objectPageClass(item: WorkspaceObject) {
  return item.kind === "collection" || item.kind === "view" ? "sheet" : "sheet document-sheet";
}

export function ObjectPage({
  workspace, item, update, titleSaved, heading, notice, loadError, source,
}: {
  workspace: ObjectPageWorkspace;
  item: WorkspaceObject;
  update: (item: WorkspaceObject) => void;
  titleSaved: (item: WorkspaceObject) => void;
  heading?: RefObject<HTMLHeadingElement | null>;
  notice?: string;
  loadError?: string;
  source?: SourceRef;
}) {
  const { api, session, fields, fieldError, refreshFields, retryFields, open } = workspace;
  const [draft, setDraft] = useState<string>();
  const [savingTitle, setSavingTitle] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const keys = useRef(operationKey());
  const pending = useRef(false);

  function showError(reason: unknown) {
    setError(reason instanceof ApiError ? reason.message : "無法連線至 API。請檢查網路連線後重試。");
  }

  async function saveTitle(title: string) {
    if (pending.current || conflict || title === item.title) return;
    pending.current = true;
    setDraft(title);
    setSavingTitle(true);
    setMessage("");
    setError("");
    try {
      const result = await api.update(item.id, title, item.version,
        keys.current(["update", item.id, title, item.version]));
      void cacheObject(session, result).catch(() => {});
      titleSaved(result);
      setDraft(undefined);
      setMessage("已儲存。");
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        setConflict(true);
        setError("物件版本有更新。請載入最新版本，核對標題後再儲存。");
      } else showError(reason);
    } finally {
      pending.current = false;
      setSavingTitle(false);
    }
  }

  async function reload() {
    if (pending.current) return;
    pending.current = true;
    setSavingTitle(true);
    setError("");
    setMessage("");
    try {
      update(await cachedObject(session, item.id));
      setConflict(false);
      setMessage("已載入最新版本。");
    } catch (reason) {
      showError(reason);
    } finally {
      pending.current = false;
      setSavingTitle(false);
    }
  }

  if (item.kind === "file") {
    return <article className="file-sheet">
      <PageComments key={item.id} api={api} objectId={item.id} file>
        <h1 className="visually-hidden" tabIndex={-1} ref={heading}>{item.title}</h1>
        <div className="file-page-actions">
          <PageIconPicker api={api} session={session} item={item} update={titleSaved} />
          <PageCommentsToggle />
        </div>
        {loadError && <p className="error" role="alert">{loadError}</p>}
        {notice && <p className="visually-hidden" role="status">{notice}</p>}
        {source?.blockId ? (
          <FileBlockSource key={source.blockId} api={api} objectId={item.id} blockId={source.blockId} />
        ) : (
          <FileOriginal key={`${item.id}:${source?.versionId ?? ""}:${source?.page ?? ""}`}
            api={api} item={item} source={source} />
        )}
      </PageComments>
    </article>;
  }

  return (
    <PageComments key={item.id} api={api} objectId={item.id}>
      <article className={objectPageClass(item)}>
        <div className="page-heading">
          <PageIconPicker key={item.id} api={api} session={session} item={item} disabled={savingTitle} update={titleSaved} />
          <h1 tabIndex={-1} ref={heading}>
            <span className="inline-title" role="textbox" aria-label="標題"
              aria-readonly={savingTitle || conflict} contentEditable={savingTitle || conflict ? false : "plaintext-only"}
              suppressContentEditableWarning
              onBlur={event => {
                if (savingTitle || conflict) return;
                const next = event.currentTarget.innerText.trim().replace(/[\r\n]+/g, " ") || item.title;
                event.currentTarget.textContent = next;
                if (next !== draft) void saveTitle(next);
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.currentTarget.textContent = draft ?? item.title;
                  event.currentTarget.blur();
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}>{draft ?? item.title}</span>
          </h1>
          <ObjectInfo item={item} />
        </div>
        {(error || loadError) && <p className="error title-error" role="alert">{error || loadError}</p>}
        {draft !== undefined && !savingTitle && (
          <div className="actions title-recovery">
            <Button type="button" disabled={conflict} onClick={() => void saveTitle(draft)}>儲存標題</Button>
            <Button type="button" onClick={() => void reload()}>載入最新版本</Button>
            <Button type="button" onClick={() => {
              setDraft(undefined);
              setConflict(false);
              setError("");
            }}>放棄修改</Button>
          </div>
        )}
        {(message || notice || savingTitle) && <p className="visually-hidden" role="status">
          {savingTitle ? "儲存標題中…" : message || notice}
        </p>}
        {fieldError && <p className="error" role="alert">
          {fieldError}{" "}
          <Button onClick={retryFields}>重新載入欄位</Button>
        </p>}
        <ObjectFields session={session} open={open} refresh={refreshFields} api={api} fields={fields} item={item} update={update} />
        {item.kind === "collection" ? (
          <Collection api={api} fields={fields} open={open} item={item} update={update} />
        ) : item.kind === "view" ? (
          <ViewPanel api={api} fields={fields} open={open} item={item} update={update} />
        ) : null}
        <ObjectEditor session={session} objectId={item.id} sourceBlockId={source?.blockId} requireOnline={Boolean(source)} />
      </article>
    </PageComments>
  );
}
