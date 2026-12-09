import { Plus, ChevronDown, ChevronLeft, ChevronRight, RotateCw, Type } from "lucide-react";
import { Button } from "./ui/button";
import { useEffect, useState, type ReactNode } from "react";
import type { ObjectPage, PropertyDefinition, Query, WorkspaceApi, WorkspaceObject } from "@zorid/core";
import { createPortal } from "react-dom";
import { ValueText } from "./value-text";
import { ObjectIcon } from "./object-icon";
import { fieldIcons } from "./property-icons";
import type { OpenInlineObject } from "./inline-object-navigation";
import "./results.css";

export function ObjectPicker({
  api,
  value,
  setValue,
  label,
  kind,
  optional = false,
}: {
  api: WorkspaceApi;
  value: string;
  setValue: (id: string) => void;
  label: string;
  kind?: WorkspaceObject["kind"];
  optional?: boolean;
}) {
  const [page, setPage] = useState<ObjectPage>({ items: [], nextOffset: null });
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const ac = new AbortController();
    api
      .query(kind ? { kind } : {}, 50, offset, ac.signal)
      .then(setPage)
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [api, kind, offset]);
  return (
    <div className="picker">
      <label>
        {label}
        <select required={!optional} value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">{optional ? "全部" : "選擇物件"}</option>
          {value && !page.items.some((o) => o.id === value) && <option value={value}>{value}</option>}
          {page.items.map((o) => (
            <option key={o.id} value={o.id}>
              {o.title} · {o.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      {(page.nextOffset != null || offset > 0) && (
        <div className="actions">
          <Button
            type="button"
            variant="ghost"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - 50))}
          >
            前一批選項
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={page.nextOffset == null}
            onClick={() => setOffset(page.nextOffset!)}
          >
            下一批選項
          </Button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Results({
  api,
  criteria,
  viewId,
  fields,
  columns = [],
  name = "查詢結果",
  refresh = 0,
  open,
  openRow,
  remove,
  layout = "table",
  compact = false,
  pagerHost,
  addProperty,
  groupBy = "",
  titleFilter = "",
  empty,
}: {
  api: WorkspaceApi;
  criteria: Query;
  viewId?: string;
  fields: PropertyDefinition[];
  columns?: string[];
  name?: string;
  refresh?: number;
  open: (o: WorkspaceObject) => void;
  openRow?: OpenInlineObject;
  remove?: (o: WorkspaceObject) => void;
  layout?: "table" | "list";
  compact?: boolean;
  pagerHost?: HTMLElement | null;
  addProperty?: (trigger: HTMLButtonElement) => void;
  groupBy?: string;
  titleFilter?: string;
  empty?: ReactNode;
}) {
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);
  const [cycle, setCycle] = useState(0);
  const [page, setPage] = useState<ObjectPage>();
  const [error, setError] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState(new Set<string>());
  const encoded = JSON.stringify(criteria);
  useEffect(() => {
    const ac = new AbortController();
    setError("");
    setPage(undefined);
    const request = viewId
      ? api.runView(viewId, limit, offset, ac.signal, titleFilter)
      : api.query(JSON.parse(encoded), limit, offset, ac.signal);
    request
      .then((p) => {
        if (!ac.signal.aborted) setPage(p);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [api, viewId, encoded, limit, offset, refresh, cycle, titleFilter]);
  if (empty && page && page.items.length === 0 && offset === 0) return empty;
  const groups = new Map<string, WorkspaceObject[]>();
  for (const item of page?.items ?? []) {
    const label = groupBy ? String(item.properties?.[groupBy] ?? "未設定") : "";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(item);
  }
  const visibleFields = columns.map((id) => ({ id, field: fields.find((f) => f.id === id) }));
  const grouped = compact && Boolean(groupBy);
  const groupKey = (group: string) => JSON.stringify([groupBy, group]);
  const isCollapsed = (group: string) => grouped && collapsedGroups.has(groupKey(group));

  function groupButton(group: string) {
    const collapsed = isCollapsed(group);
    const Chevron = collapsed ? ChevronRight : ChevronDown;
    return (
      <Button
        variant="ghost"
        className="result-group-toggle"
        aria-expanded={!collapsed}
        onClick={() => setCollapsedGroups((current) => {
          const next = new Set(current);
          const key = groupKey(group);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        })}
      >
        <Chevron aria-hidden="true" />
        {group}
      </Button>
    );
  }

  function link(o: WorkspaceObject) {
    return (
      <a
        className={compact ? "result-object-link" : undefined}
        href={"?" + new URLSearchParams({ workspace: o.workspaceId, object: o.id })}
        aria-haspopup={openRow ? "dialog" : undefined}
        onClick={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
            e.preventDefault();
            if (openRow) {
              openRow(o, e.currentTarget, updated => {
                setPage(current => current && {
                  ...current,
                  items: current.items.map(item =>
                    item.id === updated.id && item.version <= updated.version ? updated : item,
                  ),
                });
              });
            } else open(o);
          }
        }}
      >
        {compact && <ObjectIcon api={api} kind={o.kind} icon={o.icon} size={16} />}
        {compact ? <span title={o.title}>{o.title}</span> : o.title}
      </a>
    );
  }
  function objectList(items: WorkspaceObject[]) {
    return (
      <ul className="object-list" aria-label={grouped ? undefined : name}>
        {items.map((o) => (
          <li key={o.id} data-object-id={o.id}>
            {link(o)}
            {visibleFields.map(({ id, field }) => (
              <span key={id}>
                {field?.name}{" "}
                <ValueText open={open} api={api} field={field} value={o.properties?.[id]} />
              </span>
            ))}
          </li>
        ))}
      </ul>
    );
  }
  const pager = (
    <div className="pager">
      <label>
        每頁筆數
        <input
          type="number"
          min="1"
          max="100"
          value={limit}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n >= 1 && n <= 100) {
              setOffset(0);
              setLimit(n);
            }
          }}
        />
      </label>
      <Button
        type="button"
        variant="ghost"
        disabled={!offset}
        onClick={() => setOffset(Math.max(0, offset - limit))}
      >
        <ChevronLeft aria-hidden="true" />上一頁
      </Button>
      <Button
        type="button"
        variant="ghost"
        disabled={page?.nextOffset == null}
        onClick={() => setOffset(page!.nextOffset!)}
      >
        下一頁<ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
  return (
    <div className={compact ? "results compact-results" : "results"}>
      <div className="result-tools">
        <h2>{name}</h2>
        <Button variant="ghost" type="button" onClick={() => setCycle((x) => x + 1)}>
          <RotateCw aria-hidden="true" />重新執行
        </Button>
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : !page ? (
        <p role="status">載入中…</p>
      ) : (
        <>
          {layout === "list" ? (
            grouped ? (
              <div role="group" aria-label={name}>
                {[...groups].map(([group, items]) => (
                  <div className="result-list-group" key={group}>
                    {groupButton(group)}
                    {!isCollapsed(group) && objectList(items)}
                  </div>
                ))}
              </div>
            ) : objectList(page.items)
          ) : (
            <div className="table-wrap">
              <table aria-label={name}>
                <thead>
                  <tr>
                    <th scope="col">
                      {compact ? <span className="result-column-label"><Type aria-hidden="true" />標題</span> : "標題"}
                    </th>
                    {visibleFields.map(({ id, field }) => {
                      const Icon = field && fieldIcons[field.valueType];
                      const label = field?.name ?? id;
                      return (
                        <th key={id} scope="col">
                          {compact ? (
                            <span className="result-column-label">
                              {Icon && <Icon aria-hidden="true" />}
                              {label}
                            </span>
                          ) : label}
                        </th>
                      );
                    })}
                    {addProperty && <th className="result-add-property" scope="col">
                      <Button variant="ghost" aria-label="新增欄位" aria-haspopup="dialog"
                        onClick={event => addProperty(event.currentTarget)}>
                        <Plus aria-hidden="true" />{!columns.length && "新增欄位"}
                      </Button>
                    </th>}
                    {remove && <th scope="col">成員操作</th>}
                  </tr>
                </thead>
                {[...groups].map(([group, items]) => (
                  <tbody key={group}>
                    {groupBy && (
                      <tr className={grouped ? "result-table-group" : "inline-group"}>
                        <th scope="rowgroup" colSpan={1 + columns.length + Number(Boolean(remove)) + Number(Boolean(addProperty))}>
                          {grouped ? groupButton(group) : <span>{group}</span>}
                        </th>
                      </tr>
                    )}
                    {!isCollapsed(group) && items.map((o) => (
                      <tr key={o.id} data-object-id={o.id}>
                        <td>{link(o)}</td>
                        {visibleFields.map(({ id, field }) => (
                          <td key={id}>
                            <ValueText
                              open={open}
                              api={api}
                              field={field}
                              value={o.properties?.[id]}
                            />
                          </td>
                        ))}
                        {addProperty && <td />}
                        {remove && (
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              aria-label={"移除 " + o.title}
                              onClick={() => remove(o)}
                            >
                              移除
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          )}
          {!page.items.length && (
            <p className="hint">{name === "集合成員" ? "集合裡還沒有成員。" : "目前沒有符合條件的物件。"}</p>
          )}
        </>
      )}
      {compact ? pagerHost && createPortal(pager, pagerHost) : pager}
    </div>
  );
}
