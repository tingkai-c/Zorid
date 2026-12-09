import { $createCodeNode } from "@lexical/code";
import { $createHorizontalRuleNode } from "@lexical/extension";
import { $createListItemNode, $createListNode } from "@lexical/list";
import { $createInlineViewNode } from "@zorid/core/inline-view";
import { $createSourceNode } from "@zorid/core/source-node";
import { $createHeadingNode, $createQuoteNode } from "@lexical/rich-text";
import { $createTableNodeWithDimensions, $isTableCellNode, $isTableNode } from "@lexical/table";
import {
  LexicalTypeaheadMenuPlugin,
  MenuOption,
  type TriggerFn,
} from "@lexical/react/LexicalTypeaheadMenuPlugin";
import {
  $createBodyParagraph, $createColumnList, $getBlockId, $isColumnList, $preserveAdjacentListBlocks,
  $setBlockId, maxBodyColumns,
} from "@zorid/core/body";
import {
  $addUpdateTag,
  $getSelection,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  HISTORY_PUSH_TAG,
  type LexicalNode,
} from "lexical";
import {
  CodeXml, Columns2, Columns3, Columns4, Heading1, Heading2, Heading3, LayoutList, List, ListChecks, ListOrdered,
  Link2, Minus, Pilcrow, Quote, Table2, type LucideIcon,
} from "lucide-react";
import { createPortal } from "react-dom";
import { Fragment, useCallback, useRef, useState } from "react";

function createList(type: "bullet" | "number" | "check") {
  return $createListNode(type).append($createListItemNode(type === "check" ? false : undefined));
}

class BlockOption extends MenuOption {
  constructor(
    readonly label: string,
    readonly Icon: LucideIcon,
    readonly hint: string,
    readonly keywords: string,
    readonly create: () => LexicalNode,
    readonly topLevelOnly = false,
    readonly rootOnly = false,
    readonly section = "基本區塊",
  ) {
    super(label);
  }
}

export const bodyBlockOptions = [
  new BlockOption("段落", Pilcrow, "撰寫一般文字", "text plain paragraph", $createBodyParagraph),
  new BlockOption("大標題", Heading1, "建立主要章節", "h1 heading heading1 #", () => $createHeadingNode("h1")),
  new BlockOption("中標題", Heading2, "建立章節中的小節", "h2 heading heading2 ##", () => $createHeadingNode("h2")),
  new BlockOption("小標題", Heading3, "為段落加上小標", "h3 heading heading3 ###", () => $createHeadingNode("h3")),
  new BlockOption("項目清單", List, "逐項列出重點", "bullet unordered list", () => createList("bullet")),
  new BlockOption("編號清單", ListOrdered, "依順序列出步驟", "num ordered numbered list", () => createList("number")),
  new BlockOption("待辦清單", ListChecks, "勾選已完成的項目", "todo check checklist list", () => createList("check")),
  new BlockOption("引用", Quote, "凸顯一段引文", "quote blockquote", $createQuoteNode),
  new BlockOption("程式碼", CodeXml, "保留程式碼的空格與換行", "code", $createCodeNode),
  new BlockOption("分隔線", Minus, "用水平線分開內容", "divider hr rule", $createHorizontalRuleNode),
  new BlockOption("表格", Table2, "建立可直接填寫的儲存格", "table grid", () => $createTableNodeWithDimensions(2, 2, { rows: true, columns: false }), true),
  new BlockOption("表格檢視", Table2, "建立資料表或連結現有資料來源", "table view database 內嵌檢視", $createInlineViewNode, true, false, "資料庫"),
  new BlockOption("內嵌資料庫", LayoutList, "在頁面建立或連結資料庫", "database - inline database inline 內嵌檢視", $createInlineViewNode, true, false, "資料庫"),
  new BlockOption("來源引用", Link2, "連回原始檔案、頁面或區塊", "source reference link file PDF embed 檔案 嵌入", () => $createSourceNode(null), true, false, "資料與來源"),
  ...Array.from({ length: maxBodyColumns - 1 }, (_, index) => {
    const count = index + 2;
    return new BlockOption(`${count} 欄`, [Columns2, Columns3, Columns4][index] ?? Columns4,
      `將內容並排為 ${count} 欄`, `${count} columns ${count}欄 分欄 多欄 layout`, () => $createColumnList(count), false, true, "欄位配置");
  }),
];

export function matchesBlockOption(option: { label: string; keywords: string }, query: string) {
  if (/^#{1,3}$/.test(query)) return option.keywords.split(" ").includes(query);
  return (option.label + " " + option.keywords).toLowerCase().includes(query.trim().toLowerCase());
}

function $currentParagraph() {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
  const node = selection.anchor.getNode();
  const paragraph = $isParagraphNode(node) ? node : node.getParent();
  return $isParagraphNode(paragraph) ? paragraph : null;
}

const matchSlash: TriggerFn = (text, editor) => {
  if (editor.isComposing() || !/^\/[\p{L}\p{N}# -]*$/u.test(text)) return null;
  if ($currentParagraph()?.getTextContent() !== text) return null;
  return { leadOffset: 0, matchingString: text.slice(1), replaceableString: text };
};

export function BodySlashMenu({ parent }: { parent: HTMLElement }) {
  const [query, setQuery] = useState<{ text: string; rootLevel: boolean } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const exit = useRef<Animation | null>(null);
  const [closing, setClosing] = useState(false);
  const openMenu = useCallback(() => {
    exit.current?.cancel();
    exit.current = null;
    setClosing(false);
  }, []);
  const closeMenu = useCallback(() => {
    setClosing(true);
    if (!list.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = list.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 85, easing: "ease-out", fill: "both" });
    exit.current = animation;
    return animation.finished.then(() => {}, () => {});
  }, []);
  const onQueryChange = useCallback((text: string | null) => {
    if (text === null) return;
    const rootLevel = $isRootNode($currentParagraph()?.getParent());
    setQuery(previous => previous?.text === text && previous.rootLevel === rootLevel ? previous : { text, rootLevel });
  }, []);
  const options = query === null ? [] : bodyBlockOptions.filter(option =>
    (!option.rootOnly || query.rootLevel) && matchesBlockOption(option, query.text));

  return (
    <LexicalTypeaheadMenuPlugin
      anchorClassName="body-slash-anchor"
      parent={parent}
      triggerFn={matchSlash}
      onOpen={openMenu}
      onClose={closeMenu}
      options={closing ? [] : options}
      onQueryChange={onQueryChange}
      onSelectOption={(option, queryNode, closeMenu) => {
        const paragraph = queryNode?.getParent() ?? $currentParagraph();
        if (!$isParagraphNode(paragraph)) {
          closeMenu();
          return;
        }
        const blockParent = paragraph.getParent();
        if ((option.topLevelOnly && $isTableCellNode(blockParent)) || (option.rootOnly && !$isRootNode(blockParent))) {
          closeMenu();
          return;
        }

        $addUpdateTag(HISTORY_PUSH_TAG);
        const block = option.create();
        const id = $getBlockId(paragraph);
        if (id) $setBlockId(block, id);
        paragraph.replace(block);
        $preserveAdjacentListBlocks(block);
        if ($isColumnList(block)) {
          if (!block.getNextSibling()) block.insertAfter($createBodyParagraph());
          block.selectStart();
        } else if (option.topLevelOnly || !$isElementNode(block)) {
          const next = $createBodyParagraph();
          block.insertAfter(next);
          if ($isTableNode(block)) {
            block.selectStart();
          } else {
            next.selectStart();
          }
        } else {
          block.selectStart();
        }
        closeMenu();
      }}
      menuRenderFn={(anchor, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }) => {
        if (!anchor.current || query === null) return null;
        return createPortal(
          <ul ref={list} inert={closing} className="body-slash-menu" role="listbox" aria-label="插入區塊">
            {!options.length && <li className="body-slash-empty" role="presentation">沒有符合的區塊</li>}
            {options.map((option, index) => (
              <Fragment key={option.key}>
                {options[index - 1]?.section !== option.section && (
                  <li role="presentation" className="body-slash-section">{option.section}</li>
                )}
                <li
                  aria-selected={selectedIndex === index}
                  id={`typeahead-item-${index}`}
                  aria-label={option.label}
                  title={option.hint}
                  ref={option.setRefElement}
                  role="option"
                  onMouseDown={event => event.preventDefault()}
                  onPointerMove={event => {
                    if (event.pointerType === "mouse" && selectedIndex !== index) setHighlightedIndex(index);
                  }}
                  onClick={() => selectOptionAndCleanUp(option)}
                >
                  <span className="body-slash-icon"><option.Icon size={16} aria-hidden="true" /></span>
                  <span>{option.label}</span>
                </li>
              </Fragment>
            ))}
          </ul>,
          anchor.current,
        );
      }}
    />
  );
}
