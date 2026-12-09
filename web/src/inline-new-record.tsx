import { useEffect, useRef, useState } from "react";
import type { PropertyDefinition, PropertyValue, SavedView, WorkspaceApi } from "@zorid/core";
import { Plus } from "lucide-react";
import { Button } from "./ui/button";
import "./inline-new-record.css";

// Only offer quick creation when the view provides unambiguous initial values.
function defaultsFor(view: SavedView, fields: PropertyDefinition[]) {
  const query = view.query;
  if (query.kind && query.kind !== "document") return null;
  const properties: Record<string, PropertyValue> = {};
  for (const { propertyId, op, value } of query.filters ?? []) {
    const field = fields.find(field => field.id === propertyId);
    if (!field || op !== "eq" || field.multiple) return null;
    if (propertyId in properties && properties[propertyId] !== value) return null;
    properties[propertyId] = value;
  }
  return { properties, collections: query.collectionId ? [query.collectionId] : [] };
}

export function InlineNewRecord({ api, view, fields, onCreated, placement = "toolbar" }: {
  placement?: "toolbar" | "footer";
  api: WorkspaceApi;
  view: SavedView;
  fields: PropertyDefinition[];
  onCreated: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const key = useRef("");
  const pending = useRef(false);
  const defaults = defaultsFor(view, fields);

  useEffect(() => {
    if (!editing) return;
    function outside(event: PointerEvent) {
      if (!pending.current && event.target instanceof Node && !form.current?.contains(event.target) && !button.current?.contains(event.target)) setEditing(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [editing]);

  if (!defaults) return null;
  function close() {
    setEditing(false);
    button.current?.focus();
  }
  return <div className="inline-create" data-placement={placement}>
    <Button ref={button} variant={placement === "footer" ? "ghost" : "solid"} aria-expanded={editing} aria-label={placement === "footer" ? "新增頁面" : "新增資料列"} onClick={() => {
      if (editing) { if (!pending.current) close(); return; }
      key.current = crypto.randomUUID();
      setError("");
      setTitle(view.query.titleContains ?? "");
      setEditing(true);
    }}>{placement === "footer" ? <><Plus aria-hidden="true" />新增頁面</> : "新增"}</Button>
    {editing && <form ref={form} aria-label="新增資料列" onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && !pending.current) {
        event.stopPropagation();
        close();
      }
    }} onSubmit={async event => {
      event.preventDefault();
      const name = title.trim();
      if (!name || pending.current) return;
      if (view.query.titleContains && !name.toLowerCase().includes(view.query.titleContains.toLowerCase())) {
        setError(`標題須包含「${view.query.titleContains}」。`);
        return;
      }
      pending.current = true;
      setSaving(true);
      try {
        await api.create(name, key.current, defaults);
        onCreated();
        close();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "無法新增資料列");
      } finally {
        setSaving(false);
        pending.current = false;
      }
    }}>
      <input autoFocus required aria-label="資料列標題" placeholder="輸入標題…" value={title} disabled={saving} onChange={event => {
        setTitle(event.target.value);
        key.current = crypto.randomUUID();
        setError("");
      }} />
      <Button variant="ghost" type="submit" disabled={!title.trim() || saving}>建立</Button>
      {error && <span role="alert">{error}</span>}
    </form>}
  </div>;
}
