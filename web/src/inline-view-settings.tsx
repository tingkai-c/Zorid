import { operationKey, type Layout, type PropertyDefinition, type SavedView, type WorkspaceApi, type WorkspaceObject } from "@zorid/core";
import {
  ArrowDownUp, ArrowLeft, Check, ChevronRight, Ellipsis, Eye, EyeOff, List,
  ListFilter, Plus, Rows3, Table2, Type,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { DefineField, useAction } from "./fields";
import { fieldIcons } from "./property-icons";
import { Button } from "./ui/button";
import { QueryEditor } from "./views";

const sections = {
  layout: { label: "版面", icon: Table2 },
  properties: { label: "屬性顯示", icon: Eye },
  filter: { label: "篩選", icon: ListFilter },
  sort: { label: "排序", icon: ArrowDownUp },
  group: { label: "分組", icon: Rows3 },
  createProperty: { label: "新增屬性", icon: Plus },
  more: { label: "更多設定", icon: Ellipsis },
};
type Section = keyof typeof sections;
const layouts = {
  table: { label: "表格", icon: Table2 },
  list: { label: "清單", icon: List },
};

export function InlineViewSettings({
  id, panel, trigger, view, fields, api, openObject, onUpdate, onClose, group, groupFields, more, initialSection, onFieldCreated,
}: {
  id: string;
  panel: RefObject<HTMLDivElement | null>;
  trigger: RefObject<HTMLButtonElement | null>;
  view: SavedView;
  fields: PropertyDefinition[];
  api: WorkspaceApi;
  openObject: (object: WorkspaceObject) => void;
  onUpdate: (view: SavedView) => void;
  onClose: () => void;
  group: string;
  groupFields: PropertyDefinition[];
  initialSection?: "properties";
  onFieldCreated: (field: PropertyDefinition) => void;
  more: ReactNode;
}) {
  const [section, setSection] = useState<Section | null>(initialSection ?? null);
  const [title, setTitle] = useState(view.title);
  const linkKey = useRef(operationKey());
  const returnTo = useRef<Section | null>(null);
  const op = useAction();

  function goBack() {
    returnTo.current = section;
    setSection(section === "createProperty" ? "properties" : null);
  }

  useLayoutEffect(() => {
    const row = returnTo.current && panel.current?.querySelector<HTMLButtonElement>(
      `[data-settings-section="${returnTo.current}"]`,
    );
    (row || panel.current)?.focus();
    returnTo.current = null;
  }, [section, panel]);

  useEffect(() => {
    const owner = panel.current?.ownerDocument;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) {
        onClose();
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (section) {
        returnTo.current = section;
        setSection(section === "createProperty" ? "properties" : null);
      } else {
        onClose();
        trigger.current?.focus();
      }
    }
    owner?.addEventListener("pointerdown", outside);
    owner?.addEventListener("keydown", escape, true);
    return () => {
      owner?.removeEventListener("pointerdown", outside);
      owner?.removeEventListener("keydown", escape, true);
    };
  }, [onClose, panel, section, trigger]);

  const columns = view.columns ?? [];
  function save({
    layout = view.layout, visibleColumns = columns, title = view.title, groupBy,
  }: { layout?: Layout; visibleColumns?: string[]; title?: string; groupBy?: string | null }) {
    void op.run(async () => {
      const key = op.key([view.id, view.version, layout, visibleColumns, title, groupBy]);
      const updated = await api.updateView(view.id, title, view.query, layout, view.version, key, visibleColumns, groupBy);
      onUpdate(updated);
    });
  }

  function row(key: Section, value?: string | number) {
    const { label, icon: Icon } = sections[key];
    return (
      <Button variant="ghost" className="inline-settings-row" data-settings-section={key} onClick={() => setSection(key)}>
        <Icon aria-hidden="true" />
        <span className="inline-settings-label">{label}</span>
        {value !== undefined && <span className="inline-settings-value" title={String(value)}>{value}</span>}
        <ChevronRight className="inline-settings-chevron" aria-hidden="true" />
      </Button>
    );
  }

  return (
    <div id={id} ref={panel} className="inline-settings" role="dialog" aria-label="內嵌檢視設定" tabIndex={-1}>
      <div className="inline-settings-heading">
        {section && (
          <Button variant="ghost" iconOnly aria-label="返回檢視設定" onClick={goBack}>
            <ArrowLeft aria-hidden="true" />
          </Button>
        )}
        <span>{section ? sections[section].label : "內嵌檢視設定"}</span>
        {section === null && (
          <Button className="inline-settings-done" variant="ghost" onClick={() => { onClose(); trigger.current?.focus(); }}>
            完成
          </Button>
        )}
      </div>
      {section === null && (
        <>
          {row("layout", layouts[view.layout].label)}
          {row("properties", columns.length + 1)}
          <div className="inline-settings-section">
            {row("filter", view.query.filters?.length || undefined)}
            {row("sort", view.query.sort?.length || undefined)}
            {row("group", groupFields.find((field) => field.id === group)?.name)}
          </div>
          <div className="inline-settings-section">{row("more")}</div>
        </>
      )}
      {section === "layout" && (Object.keys(layouts) as Layout[]).map((layout) => {
        const { icon: Icon, label } = layouts[layout];
        return (
          <Button key={layout} variant="ghost" className="inline-settings-row"
            aria-pressed={view.layout === layout} disabled={op.busy}
            onClick={() => { if (view.layout !== layout) save({ layout }); }}>
            <Icon aria-hidden="true" /><span className="inline-settings-label">{label}</span>
            {view.layout === layout && <Check aria-hidden="true" />}
          </Button>
        );
      })}
      {section === "properties" && (
        <>
          <div className="inline-settings-fixed-property">
            <Type aria-hidden="true" /><span className="inline-settings-label">標題</span>
            <Eye aria-hidden="true" />
          </div>
          {fields.map((field) => {
            const Icon = fieldIcons[field.valueType];
            const visible = columns.includes(field.id);
            const Visibility = visible ? Eye : EyeOff;
            return (
              <Button key={field.id} variant="ghost" className="inline-settings-row"
                aria-pressed={visible} title={field.name} disabled={op.busy}
                onClick={() => save({ visibleColumns: visible ? columns.filter((id) => id !== field.id) : [...columns, field.id] })}>
                <Icon aria-hidden="true" /><span className="inline-settings-label">{field.name}</span>
                <Visibility aria-hidden="true" />
              </Button>
            );
          })}
          <div className="inline-settings-section">{row("createProperty")}</div>
        </>
      )}
      {section === "createProperty" && (
        <div className="inline-settings-detail">
          <DefineField api={api} onCreated={async (field) => {
            onFieldCreated(field);
            const visibleColumns = [...new Set([...columns, field.id])];
            const key = linkKey.current([view.id, view.version, visibleColumns]);
            const updated = await api.updateView(view.id, view.title, view.query, view.layout, view.version, key, visibleColumns);
            onUpdate(updated);
            goBack();
          }} />
        </div>
      )}
      {(section === "filter" || section === "sort") && (
        <div className="inline-settings-detail">
          <QueryEditor key={section} api={api} fields={fields} mode={section} saved={view} open={openObject}
            update={(updated) => { onUpdate(updated); goBack(); }} />
        </div>
      )}
      {section === "group" && (
        <div className="inline-settings-detail">
          <label>
            本頁依欄位分組
            <select value={group} disabled={op.busy} onChange={(event) => save({ groupBy: event.target.value || null })}>
              <option value="">不分組</option>
              {groupFields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}
            </select>
          </label>
        </div>
      )}
      {section === "more" && (
        <div className="inline-settings-detail">
          <form className="inline-settings-rename" onSubmit={(event) => {
            event.preventDefault();
            save({ title: title.trim() });
          }}>
            <label>檢視名稱<input required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            <Button type="submit" variant="ghost" disabled={op.busy || !title.trim() || title.trim() === view.title}>更名</Button>
          </form>
          {more}
        </div>
      )}
      {op.feedback}
    </div>
  );
}
