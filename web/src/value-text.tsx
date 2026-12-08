import { Fragment, useEffect, useState } from "react";
import type { PropertyDefinition, PropertyValue, WorkspaceApi, WorkspaceObject } from "@zorid/core";

function Reference({
  api,
  id,
  open,
}: {
  api: WorkspaceApi;
  id: string;
  open?: (o: WorkspaceObject) => void;
}) {
  const [object, setObject] = useState<WorkspaceObject>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api
      .get(id, controller.signal)
      .then((o) => {
        if (!controller.signal.aborted) setObject(o);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [api, id]);
  if (!object) return <span title={id}>{failed ? "無法讀取引用" : "載入引用中…"}</span>;
  if (!open) return <span title={id}>{object.title}</span>;
  return (
    <a
      href={"?" + new URLSearchParams({ workspace: object.workspaceId, object: id })}
      title={id}
      onClick={(e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          open(object);
        }
      }}
    >
      {object.title}
    </a>
  );
}

export function ValueText({
  api,
  field,
  value,
  open,
}: {
  api: WorkspaceApi;
  open?: (o: WorkspaceObject) => void;
  field?: PropertyDefinition;
  value?: PropertyValue;
}) {
  if (value == null) return <>—</>;
  if (field?.valueType !== "reference") return <>{Array.isArray(value) ? value.join("、") : String(value)}</>;
  const refs = Array.isArray(value) ? value : [value];
  return (
    <>
      {refs.map((id, index) => (
        <Fragment key={String(id)}>
          {index > 0 && "、"}
          <Reference api={api} id={String(id)} open={open} />
        </Fragment>
      ))}
    </>
  );
}
