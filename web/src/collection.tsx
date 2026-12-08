import { Button } from "./ui/button";
import { useState } from "react";
import type { WorkspaceApi, PropertyDefinition, WorkspaceObject } from "@zorid/core";
import { FieldOptions, useAction } from "./fields";
import { ObjectPicker, Results } from "./results";

export function Collection({
  api,
  item,
  fields,
  open,
  update,
}: {
  api: WorkspaceApi;
  item: WorkspaceObject;
  fields: PropertyDefinition[];
  open: (o: WorkspaceObject) => void;
  update: (o: WorkspaceObject) => void;
}) {
  const op = useAction();
  const [newMember, setMember] = useState("");
  const [refresh, setRefresh] = useState(0);
  const columns = item.columns ?? [];
  async function membership(member: WorkspaceObject, add: boolean) {
    const current = member.collections ?? [];
    const next = add ? [...new Set([...current, item.id])] : current.filter((id) => id !== item.id);
    const change = { version: member.version, collections: next };
    await api.patch(member.id, change, op.key(["membership", member.id, change]));
    if (member.id === item.id) update(await api.get(item.id));
    setRefresh((n) => n + 1);
    setMember("");
  }
  async function setColumns(next: string[]) {
    const patch = { version: item.version, columns: next };
    update(await api.patch(item.id, patch, op.key(["columns", item.id, patch])));
  }
  return (
    <section aria-label="集合設定" className="panel">
      <Results
        {...{ api, fields, columns, open, refresh }}
        criteria={{ collectionId: item.id }}
        name="集合成員"
        remove={(o) => {
          if (!op.busy) void op.run(() => membership(o, false), "已移除成員。");
        }}
      />
      <form
        className="subform"
        onSubmit={(e) => {
          e.preventDefault();
          void op.run(async () => membership(await api.get(newMember), true), "已加入成員。");
        }}
      >
        <ObjectPicker api={api} label="加入物件" value={newMember} setValue={setMember} />
        <Button type="submit" variant="solid" disabled={op.busy || !newMember}>加入集合</Button>
      </form>
      <details className="subform">
        <summary>顯示欄位與順序</summary>
        <ol className="collection-columns">
          {columns.map((id, i) => (
            <li key={id}>
              {fields.find((f) => f.id === id)?.name ?? id}
              <Button
                type="button"
                variant="ghost"
                disabled={!i || op.busy}
                onClick={() => {
                  const next = columns.slice();
                  [next[i], next[i - 1]] = [next[i - 1], next[i]];
                  void op.run(() => setColumns(next));
                }}
              >
                上移
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={op.busy}
                onClick={() => void op.run(() => setColumns(columns.filter((x) => x !== id)))}
              >
                隱藏
              </Button>
            </li>
          ))}
        </ol>
        <label>
          加入顯示欄位
          <select
            value=""
            disabled={op.busy}
            onChange={(e) => {
              if (e.target.value) void op.run(() => setColumns([...columns, e.target.value]));
            }}
          >
            <option value="">選擇欄位</option>
            <FieldOptions fields={fields.filter((f) => !columns.includes(f.id))} />
          </select>
        </label>
      </details>
      {op.feedback}
    </section>
  );
}
