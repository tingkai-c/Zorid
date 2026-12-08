import { Button } from "./ui/button";
import { useEffect, useRef, useState } from "react";
import {
  operationKey,
  type PropertyDefinition,
  type Session,
  type ValueType,
  type WorkspaceApi,
  type WorkspaceObject,
} from "@klac/core";

import { ObjectPicker } from "./results";
import { ValueText } from "./value-text";
import { queuePropertyEdit, resolvePropertyEdit, watchPropertyQueue, type PropertyEdit } from "./sync/property-queue";

export const types: Record<ValueType, string> = {
  text: "文字",
  number: "數字",
  date: "日期",
  boolean: "布林",
  reference: "物件引用",
};

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const key = useRef(operationKey());
  const pending = useRef(false);
  async function run(work: () => Promise<void>, success = "") {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
      key.current = operationKey();
      setNotice(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失敗");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    key: key.current,
    run,
    feedback: (
      <>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </>
    ),
  };
}

export function FieldOptions({ fields }: { fields: PropertyDefinition[] }) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const f of fields) {
    if (names.has(f.name)) duplicates.add(f.name);
    names.add(f.name);
  }
  return fields.map((f) => (
    <option key={f.id} value={f.id} title={f.id}>
      {f.name} · {types[f.valueType]}
      {duplicates.has(f.name) && " · " + f.id}
    </option>
  ));
}
function DefineField({
  api,
  onCreated,
}: {
  api: WorkspaceApi;
  onCreated: (f: PropertyDefinition) => Promise<void>;
}) {
  const op = useAction();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ValueType>("text");
  const [multi, setMulti] = useState(false);
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void op.run(async () => {
            const f = await api.defineField(
              name.trim(),
              kind,
              multi,
              op.key(["define", name.trim(), kind, multi]),
            );
            await onCreated(f);
            setName("");
          }, "已建立欄位。");
        }}
      >
        <label>
          欄位名稱
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          欄位型別
          <select value={kind} onChange={(e) => setKind(e.target.value as ValueType)}>
            {Object.entries(types).map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} />
          允許多值
        </label>
        <Button type="submit" variant="solid" disabled={op.busy || !name.trim()}>建立欄位</Button>
      </form>
      {op.feedback}
    </>
  );
}
export function FieldCatalog({
  api,
  fields,
  refresh,
}: {
  api: WorkspaceApi;
  fields: PropertyDefinition[];
  refresh: () => Promise<void>;
}) {
  const op = useAction();
  const [selected, setSelected] = useState("");
  const [newName, setNewName] = useState("");
  const field = fields.find((f) => f.id === selected);
  return (
    <section aria-label="工作空間欄位" className="panel">
      <h2>工作空間欄位</h2>
      <DefineField
        api={api}
        onCreated={async (f) => {
          await refresh();
          setSelected(f.id);
          setNewName(f.name);
        }}
      />
      {fields.length > 0 && (
        <form
          className="subform"
          onSubmit={(e) => {
            e.preventDefault();
            if (field)
              void op.run(async () => {
                await api.renameField(
                  field,
                  newName.trim(),
                  op.key(["rename", field.id, field.version, newName.trim()]),
                );
                await refresh();
              }, "已重新命名。");
          }}
        >
          <label>
            既有欄位
            <select
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setNewName(fields.find((f) => f.id === e.target.value)?.name ?? "");
              }}
            >
              <option value="">選擇欄位</option>
              <FieldOptions fields={fields} />
            </select>
          </label>
          {field && (
            <>
              <label>
                新名稱
                <input required value={newName} onChange={(e) => setNewName(e.target.value)} />
              </label>
              <Button type="submit" variant="solid" disabled={op.busy || !newName.trim() || newName.trim() === field.name}>重新命名</Button>
            </>
          )}
        </form>
      )}
      {op.feedback}
    </section>
  );
}

export function scalar(text: string, type: ValueType) {
  if (type === "number") {
    if (text.trim() === "" || !Number.isFinite(Number(text))) throw Error("請輸入有效數字。");
    return Number(text);
  }
  if (type === "boolean") {
    if (text === "true" || text === "false") return text === "true";
    throw Error("布林值請使用 true 或 false。");
  }
  return text;
}
function FieldEditor({
  api,
  session,
  field,
  item,
  pending,
}: {
  api: WorkspaceApi;
  session: Session;
  field: PropertyDefinition;
  item: WorkspaceObject;
  pending?: PropertyEdit;
}) {
  const op = useAction();
  const value = item.properties?.[field.id];
  const [draft, setDraft] = useState(
    Array.isArray(value) ? value.join("\n") : value == null ? "" : String(value),
  );
  async function save(clear: boolean) {
    const v = clear
      ? null
      : field.multiple
        ? draft
            .split("\n")
            .filter(Boolean)
            .map((t) => scalar(t, field.valueType))
        : scalar(draft, field.valueType);
    await queuePropertyEdit(session, item, field.id, v);
  }
  if (pending) {
    const pendingValue = (value: PropertyEdit["value"]) =>
      value == null ? "（清除值）" : <ValueText api={api} field={field} value={value} />;
    return (
      <div className="subform">
        {pending.conflict ? (
          <>
            <p role="alert" className="error">此欄位已在其他裝置修改。</p>
            <dl>
              <div><dt>本機值</dt><dd>{pendingValue(pending.value)}</dd></div>
              <div><dt>伺服器值</dt><dd>{pendingValue(pending.conflict.value)}</dd></div>
            </dl>
          </>
        ) : pending.error ? (
          <p role="alert" className="error">{pending.error}</p>
        ) : (
          <p role="status">欄位修改已保留，等待同步。 <span>{pendingValue(pending.value)}</span></p>
        )}
        {(pending.conflict || pending.error) && (
          <div className="actions">
            <Button disabled={op.busy} onClick={() => void op.run(
              () => resolvePropertyEdit(session, item.id, pending.id, true),
            )}>{pending.conflict ? "保留本機值並同步" : "重試同步"}</Button>
            <Button variant="ghost" disabled={op.busy} onClick={() => void op.run(
              () => resolvePropertyEdit(session, item.id, pending.id, false),
            )}>{pending.conflict ? "採用伺服器值" : "捨棄本機修改"}</Button>
          </div>
        )}
        {op.feedback}
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void op.run(() => save(false));
      }}
    >
      {field.valueType === "reference" ? (
        <>
          {field.multiple && (
            <p className="hint">
              {draft ? <ValueText api={api} field={field} value={draft.split("\n")} /> : "尚未選取引用"}
            </p>
          )}
          <ObjectPicker
            api={api}
            label="欄位值"
            value={field.multiple ? "" : draft}
            setValue={(id) =>
              setDraft(
                field.multiple
                  ? [...new Set([...draft.split("\n").filter(Boolean), id])].filter(Boolean).join("\n")
                  : id,
              )
            }
            optional={field.multiple}
          />
          {field.multiple && draft && (
            <Button type="button" variant="ghost" onClick={() => setDraft("")}>
              重新選取引用
            </Button>
          )}
        </>
      ) : (
        <label>
          欄位值
          {field.multiple ? (
            <textarea value={draft} placeholder="每行一個值" onChange={(e) => setDraft(e.target.value)} />
          ) : field.valueType === "boolean" ? (
            <select required value={draft} onChange={(e) => setDraft(e.target.value)}>
              <option value="">選擇</option>
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
          ) : (
            <input
              type={field.valueType === "date" ? "date" : field.valueType === "number" ? "number" : "text"}
              step="any"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          )}
        </label>
      )}
      <div className="actions">
        <Button type="submit" variant="solid" disabled={op.busy}>儲存欄位值</Button>
        {value != null && (
          <Button
            type="button"
            variant="ghost"
            disabled={op.busy}
            onClick={() => void op.run(() => save(true))}
          >
            清除值
          </Button>
        )}
      </div>
      {op.feedback}
    </form>
  );
}
export function ObjectFields({
  api,
  session,
  fields,
  item,
  update,
  refresh,
  open,
}: {
  api: WorkspaceApi;
  session: Session;
  fields: PropertyDefinition[];
  item: WorkspaceObject;
  update: (o: WorkspaceObject) => void;
  refresh: () => Promise<void>;
  open: (o: WorkspaceObject) => void;
}) {
  const [selected, setSelected] = useState("");
  const [edits, setEdits] = useState<PropertyEdit[]>([]);
  const [queueError, setQueueError] = useState("");
  const updateItem = useRef(update);
  updateItem.current = update;
  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    void watchPropertyQueue(session, item.id, ({ edits, item }) => {
      if (!active) return;
      setEdits(edits);
      if (item) updateItem.current(item);
    }).then((unsubscribe) => {
      if (active) stop = unsubscribe;
      else unsubscribe();
    }).catch((error) => {
      if (active) setQueueError(error instanceof Error ? error.message : "無法取得本機欄位修改。");
    });
    return () => {
      active = false;
      stop?.();
    };
  }, [session, item.id]);
  const field = fields.find((f) => f.id === selected);
  return (
    <section className="panel" aria-label="物件屬性">
      <h2>屬性</h2>
      {queueError && <p role="alert" className="error">{queueError}</p>}
      {edits.length > 0 && (
        <ul className="property-queue" aria-label="待同步的欄位">
          {edits.map((edit) => (
            <li key={edit.id}>
              <Button type="button" variant="ghost" onClick={() => setSelected(edit.fieldId)}>
                {fields.find((field) => field.id === edit.fieldId)?.name ?? edit.fieldId}
                {" · "}{edit.conflict ? "有衝突" : edit.error ? "同步失敗" : "待同步"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <dl>
        {fields
          .filter((f) => item.properties?.[f.id] != null)
          .map((f) => (
            <div className="prop" key={f.id}>
              <dt title={f.id}>{f.name}</dt>
              <dd>
                <ValueText open={open} api={api} field={f} value={item.properties?.[f.id]} />
              </dd>
            </div>
          ))}
      </dl>
      <label>
        物件欄位
        <select value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">選擇欄位</option>
          <FieldOptions fields={fields} />
        </select>
      </label>
      <details>
        <summary>建立新欄位</summary>
        <DefineField
          api={api}
          onCreated={async (f) => {
            await refresh();
            setSelected(f.id);
          }}
        />
      </details>
      {field && (
        <FieldEditor
          key={JSON.stringify([item.id, field.id, item.propertyVersions?.[field.id]])}
          {...{ api, session, field, item }}
          pending={edits.find((edit) => edit.fieldId === field.id)}
        />
      )}
    </section>
  );
}
