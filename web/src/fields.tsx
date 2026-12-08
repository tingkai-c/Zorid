import { Button } from "./ui/button";
import { Popover } from "@base-ui/react/popover";
import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronUp, Copy, Hash, Info, Link2, Pencil, Plus, Square, SquareCheck, Type } from "lucide-react";
import {
  operationKey,
  type PropertyDefinition,
  type PropertyValue,
  type Session,
  type ValueType,
  type WorkspaceApi,
  type WorkspaceObject,
} from "@zorid/core";

import { ObjectPicker } from "./results";
import { ValueText } from "./value-text";
import "./properties.css";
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

function PropertyValueText({ api, field, value }: {
  api: WorkspaceApi;
  field: PropertyDefinition;
  value: PropertyValue;
}) {
  if (field.valueType !== "boolean") return <ValueText api={api} field={field} value={value} />;
  const values = Array.isArray(value) ? value : [value];
  return (
    <span className="object-property-booleans">
      {values.map((entry, index) => {
        const Icon = entry ? SquareCheck : Square;
        return <span key={index}><Icon size={14} aria-hidden="true" />{entry ? "是" : "否"}</span>;
      })}
    </span>
  );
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
      value == null ? "（清除值）" : <PropertyValueText api={api} field={field} value={value} />;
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
const fieldIcons = {
  text: Type,
  number: Hash,
  date: CalendarDays,
  boolean: SquareCheck,
  reference: Link2,
};

export function ObjectInfo({ item }: { item: WorkspaceObject }) {
  const [message, setMessage] = useState("");
  return (
    <Popover.Root onOpenChange={() => setMessage("")}>
      <Popover.Trigger render={<Button className="object-info-trigger" iconOnly variant="ghost"
        aria-label="物件資訊" title="物件資訊" />}>
        <Info aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="object-info-positioner" align="end" sideOffset={5}>
          <Popover.Popup className="object-info-popup">
            <Popover.Title>物件資訊</Popover.Title>
            <dl>
              <dt>Object ID</dt>
              <dd><code>{item.id}</code></dd>
              <dt>版本</dt>
              <dd>{item.version}</dd>
            </dl>
            <Button variant="ghost" onClick={async () => {
              try {
                await navigator.clipboard.writeText(item.id);
                setMessage("已複製 ID");
              } catch {
                setMessage("無法複製 ID");
              }
            }}><Copy aria-hidden="true" />複製物件 ID</Button>
            {message && <p role="status">{message}</p>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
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
  const [adding, setAdding] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const id = useId();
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
  const pendingByField = new Map(edits.map((edit) => [edit.fieldId, edit]));
  const rows = fields.filter((field) =>
    field.id === selected || item.properties?.[field.id] != null || pendingByField.has(field.id),
  );
  const compactRows = rows.filter((field, index) =>
    index < 5 || field.id === selected || pendingByField.has(field.id),
  );
  const hiddenCount = rows.length - compactRows.length;
  const visibleFields = showAll ? rows : compactRows;
  const hiddenEdits = edits.filter((edit) => !fields.some((field) => edit.fieldId === field.id));
  useEffect(() => {
    if (selected) document.getElementById(id + "-" + selected)
      ?.querySelector<HTMLElement>("input,select,textarea,button")?.focus();
  }, [id, selected]);

  function chooseField(fieldId: string) {
    setSelected(fieldId);
    setAdding(false);
  }

  return (
    <section className="object-properties" aria-label="物件屬性">
      {queueError && <p role="alert" className="error">{queueError}</p>}
      {hiddenEdits.map((edit) => (
        <p key={edit.id} role="status">欄位 {edit.fieldId} 有待處理的本機修改。</p>
      ))}
      {visibleFields.length > 0 && (
        <dl id={id + "-list"} className="object-property-list">
          {visibleFields.map((field) => {
            const FieldIcon = fieldIcons[field.valueType];
            const pending = pendingByField.get(field.id);
            const active = selected === field.id;
            const value = pending ? pending.value : item.properties?.[field.id];
            const editorId = id + "-" + field.id;
            const status = pending && (pending.conflict ? "有衝突" : pending.error ? "同步失敗" : "待同步");
            const edit = () => setSelected(active ? "" : field.id);
            return (
              <div className="object-property-row" key={field.id}>
                <dt title={field.id}>
                  <FieldIcon size={16} strokeWidth={1.65} aria-hidden="true" />
                  <span>{field.name}</span>
                  {fields.some((other) => other.id !== field.id && other.name === field.name) &&
                    <small>{field.id.slice(0, 8)}</small>}
                </dt>
                <dd className="object-property-value">
                  {field.valueType === "reference" && value != null ? (
                    <div className="object-property-reference">
                      <span><ValueText open={open} api={api} field={field} value={value} /></span>
                      <Button
                        variant="ghost"
                        iconOnly
                        aria-label={`編輯 ${field.name}`}
                        aria-expanded={active}
                        aria-controls={editorId}
                        onClick={edit}
                      ><Pencil aria-hidden="true" /></Button>
                    </div>
                  ) : (
                    <Button
                      className="object-property-value-button"
                      variant="ghost"
                      aria-label={`編輯 ${field.name}`}
                      aria-describedby={editorId + "-value"}
                      aria-expanded={active}
                      aria-controls={editorId}
                      onClick={edit}
                    >
                      <span id={editorId + "-value"}>
                        {value == null ? "空白" : <PropertyValueText api={api} field={field} value={value} />}
                      </span>
                    </Button>
                  )}
                  {status && <span className="object-property-status" role="status">{status}</span>}
                </dd>
                <dd id={editorId} className="object-property-editor" hidden={!active}>
                  {active && (
                    <FieldEditor
                      key={item.propertyVersions?.[field.id]}
                      {...{ api, session, field, item, pending }}
                    />
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {hiddenCount > 0 && (
        <Button
          className="object-property-add"
          variant="ghost"
          aria-expanded={showAll}
          aria-controls={id + "-list"}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          {showAll ? "顯示較少屬性" : `另外 ${hiddenCount} 個屬性`}
        </Button>
      )}
      <Button
        className="object-property-add"
        variant="ghost"
        aria-expanded={adding}
        aria-controls={id + "-add"}
        onClick={() => setAdding(!adding)}
      >
        <Plus aria-hidden="true" />
        新增屬性
      </Button>
      <div id={id + "-add"} className="object-property-add-panel" hidden={!adding}>
        {adding && (
          <>
            <label>
              物件欄位
              <select value="" onChange={(event) => chooseField(event.target.value)}>
                <option value="">選擇欄位</option>
                <FieldOptions fields={fields} />
              </select>
            </label>
            <details>
              <summary>建立新欄位</summary>
              <DefineField
                api={api}
                onCreated={async (field) => {
                  await refresh();
                  chooseField(field.id);
                }}
              />
            </details>
          </>
        )}
      </div>
    </section>
  );
}
