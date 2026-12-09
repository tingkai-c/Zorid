import { ListFilterPlus, ListOrdered } from "lucide-react";
import { Button } from "./ui/button";
import { useEffect, useState } from "react";
import type { WorkspaceApi, Query, PropertyDefinition, WorkspaceObject, SavedView, Layout } from "@zorid/core";
import { FieldOptions, scalar, useAction } from "./fields";
import { ObjectPicker, Results } from "./results";

type Filter = NonNullable<Query["filters"]>[number];
type Sort = NonNullable<Query["sort"]>[number];
type Row = { key: number; field: string; op: Filter["op"]; value: string };
const operationLabel: Record<Filter["op"], string> = {
  eq: "等於",
  contains: "包含",
  gte: "大於或等於",
  lte: "小於或等於",
};
function operators(field?: PropertyDefinition): Filter["op"][] {
  if (field?.multiple) return ["contains"];
  if (field?.valueType === "text") return ["eq", "contains"];
  if (field?.valueType === "number" || field?.valueType === "date") return ["eq", "gte", "lte"];
  return ["eq"];
}
export function QueryEditor({
  api,
  fields,
  open,
  saved,
  update,
  mode,
}: {
  api: WorkspaceApi;
  fields: PropertyDefinition[];
  open: (o: WorkspaceObject) => void;
  saved?: SavedView;
  update?: (v: SavedView) => void;
  mode?: "filter" | "sort";
}) {
  const q = saved?.query;
  const [source, setSource] = useState(q?.collectionId ?? "");
  const [kind, setKind] = useState<NonNullable<Query["kind"]> | "">(q?.kind ?? "");
  const [rows, setRows] = useState<Row[]>(
    (q?.filters ?? []).map((f, i) => ({ key: i, field: f.propertyId, op: f.op, value: String(f.value) })),
  );
  const [sorts, setSorts] = useState<Sort[]>(q?.sort ?? []);
  const [layout, setLayout] = useState<Layout>(saved?.layout ?? "table");
  const [columns, setColumns] = useState<string[]>(saved?.columns ?? []);
  const [title, setTitle] = useState(saved?.title ?? "");
  const [preview, setPreview] = useState<{ query: Query; seq: number; layout: Layout; columns: string[] }>();
  const op = useAction();
  function criteria(): Query {
    const filters = mode === "sort" ? q?.filters : rows.map((r) => {
      const f = fields.find((f) => f.id === r.field);
      if (!f || !r.value.trim()) throw Error("請選擇篩選欄位並填寫條件值。");
      return { propertyId: r.field, op: r.op, value: scalar(r.value, f.valueType) };
    });
    if (mode !== "filter" && sorts.some((s) => !s.propertyId)) throw Error("請選擇排序欄位。");
    return {
      ...q,
      collectionId: source || undefined,
      kind: kind || undefined,
      filters,
      sort: mode === "filter" ? q?.sort : sorts,
    };
  }
  function change(key: number, change: Partial<Row>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }
  async function save() {
    const query = criteria();
    const key = op.key(["view", saved?.id ?? null, saved?.version ?? null, title, query, layout, columns]);
    const result = saved
      ? await api.updateView(saved.id, title, query, layout, saved.version, key, columns)
      : await api.createView(title, query, layout, key, columns);
    if (saved && update) update(result);
    else open(result);
  }
  return (
    <section className={mode ? "query-editor query-editor-compact" : "panel query-editor"} aria-label="查詢設定">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (mode) void op.run(save);
          else void op.run(async () =>
            setPreview({ query: criteria(), seq: (preview?.seq ?? 0) + 1, layout, columns }),
          );
        }}
      >
        {!mode && (
          <div className="filter-row">
            <ObjectPicker
              api={api}
              label="查詢集合"
              kind="collection"
              value={source}
              setValue={setSource}
              optional
            />
            <label>
              物件種類
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="">全部</option>
                <option value="document">文件</option>
                <option value="file">檔案</option>
                <option value="collection">集合</option>
                <option value="view">檢視</option>
              </select>
            </label>
          </div>
        )}
        {mode !== "sort" && rows.map((r) => {
          const f = fields.find((f) => f.id === r.field);
          return (
            <div className="filter-row" key={r.key}>
              <label>
                篩選欄位
                <select
                  value={r.field}
                  onChange={(e) => {
                    const next = fields.find((f) => f.id === e.target.value);
                    change(r.key, { field: e.target.value, op: operators(next)[0], value: "" });
                  }}
                >
                  <option value="">選擇欄位</option>
                  <FieldOptions fields={fields} />
                </select>
              </label>
              <label>
                運算子
                <select value={r.op} onChange={(e) => change(r.key, { op: e.target.value as Row["op"] })}>
                  {operators(f).map((o) => (
                    <option key={o} value={o}>
                      {operationLabel[o]}
                    </option>
                  ))}
                </select>
              </label>
              {f?.valueType === "reference" ? (
                <ObjectPicker
                  api={api}
                  label="條件值"
                  value={r.value}
                  setValue={(value) => change(r.key, { value })}
                />
              ) : (
                <label>
                  條件值
                  {f?.valueType === "boolean" ? (
                    <select value={r.value} onChange={(e) => change(r.key, { value: e.target.value })}>
                      <option value="">選擇</option>
                      <option>true</option>
                      <option>false</option>
                    </select>
                  ) : (
                    <input
                      type={f?.valueType === "number" ? "number" : f?.valueType === "date" ? "date" : "text"}
                      step="any"
                      value={r.value}
                      onChange={(e) => change(r.key, { value: e.target.value })}
                    />
                  )}
                </label>
              )}
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
              >
                移除條件
              </Button>
            </div>
          );
        })}
        {mode !== "filter" && sorts.map((s, i) => (
          <div className="filter-row" key={i}>
            <label>
              排序欄位
              <select
                value={s.propertyId}
                onChange={(e) =>
                  setSorts((ss) => ss.map((v, j) => (j === i ? { ...v, propertyId: e.target.value } : v)))
                }
              >
                <option value="">選擇欄位</option>
                <FieldOptions fields={fields.filter((f) => !f.multiple && f.valueType !== "reference")} />
              </select>
            </label>
            <label>
              順序
              <select
                value={s.direction}
                onChange={(e) =>
                  setSorts((ss) =>
                    ss.map((v, j) =>
                      j === i ? { ...v, direction: e.target.value as Sort["direction"] } : v,
                    ),
                  )
                }
              >
                <option value="asc">升冪</option>
                <option value="desc">降冪</option>
              </select>
            </label>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setSorts((ss) => ss.filter((_, j) => j !== i))}
            >
              移除排序
            </Button>
          </div>
        ))}
        <div className="actions">
          {mode !== "sort" && (
            <Button
              type="button"
              variant="ghost"
              onClick={() =>
                setRows((rs) => [
                  ...rs,
                  { key: Math.max(0, ...rs.map((r) => r.key)) + 1, field: "", value: "", op: "eq" },
                ])
              }
            >
              <ListFilterPlus aria-hidden="true" />新增條件
            </Button>
          )}
          {mode !== "filter" && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setSorts((ss) => [...ss, { propertyId: "", direction: "asc" }])}
            >
              <ListOrdered aria-hidden="true" />新增排序
            </Button>
          )}
          <Button type="submit" variant="solid" disabled={op.busy}>
            {mode ? "儲存檢視設定" : "預覽查詢"}
          </Button>
        </div>
      </form>
      {!mode && (
        <details className="subform" open={saved ? true : undefined}>
          <summary>儲存檢視</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void op.run(save);
            }}
          >
            <label>
              檢視名稱
              <input value={title} required onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              版面
              <select value={layout} onChange={(e) => setLayout(e.target.value as Layout)}>
                <option value="table">表格</option>
                <option value="list">清單</option>
              </select>
            </label>
            {fields.length > 0 && (
              <fieldset className="display-fields">
                <legend>顯示欄位</legend>
                {fields.map((f) => (
                  <label key={f.id} className="inline-check">
                    <input
                      type="checkbox"
                      checked={columns.includes(f.id)}
                      onChange={(e) =>
                        setColumns((cs) => (e.target.checked ? [...cs, f.id] : cs.filter((id) => id !== f.id)))
                      }
                    />
                    {f.name}
                  </label>
                ))}
              </fieldset>
            )}
            <Button type="submit" variant="solid" disabled={op.busy || !title.trim()}>{saved ? "儲存檢視設定" : "建立檢視"}</Button>
          </form>
        </details>
      )}
      {op.feedback}
      {preview && (
        <Results
          key={preview.seq}
          {...{ api, fields, open }}
          columns={preview.columns}
          criteria={preview.query}
          name="預覽結果"
          layout={preview.layout}
        />
      )}
    </section>
  );
}

export function ViewPanel({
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
  const [view, setView] = useState<SavedView>();
  const [error, setError] = useState("");
  useEffect(() => {
    const ac = new AbortController();
    api
      .view(item.id, ac.signal)
      .then((v) => {
        if (!ac.signal.aborted) setView(v);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [api, item.id, item.version]);
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!view) return <p role="status">載入檢視…</p>;
  return (
    <section className="panel">
      <Results
        key={view.version}
        {...{ api, fields, open }}
        viewId={view.id}
        criteria={view.query}
        columns={view.columns}
        layout={view.layout}
      />
      <details className="subform">
        <summary>編輯查詢條件</summary>
        <QueryEditor
          key={view.version}
          {...{ api, fields, open }}
          saved={view}
          update={(v) => {
            setView(v);
            update(v);
          }}
        />
      </details>
    </section>
  );
}
