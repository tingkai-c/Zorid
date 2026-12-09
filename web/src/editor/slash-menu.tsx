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
import { useCallback, useState } from "react";

function createList(type: "bullet" | "number" | "check") {
  return $createListNode(type).append($createListItemNode(type === "check" ? false : undefined));
}

class BlockOption extends MenuOption {
  constructor(
    readonly label: string,
    readonly Icon: LucideIcon,
    readonly keywords: string,
    readonly create: () => LexicalNode,
    readonly topLevelOnly = false,
    readonly rootOnly = false,
  ) {
    super(label);
  }
}

export const bodyBlockOptions = [
  new BlockOption("段落", Pilcrow, "p paragraph text", $createBodyParagraph),
  new BlockOption("大標題", Heading1, "h1 heading heading1", () => $createHeadingNode("h1")),
  new BlockOption("中標題", Heading2, "h2 heading heading2", () => $createHeadingNode("h2")),
  new BlockOption("小標題", Heading3, "h3 heading heading3", () => $createHeadingNode("h3")),
  new BlockOption("項目清單", List, "unordered bullet list", () => createList("bullet")),
  new BlockOption("編號清單", ListOrdered, "ordered numbered list", () => createList("number")),
  new BlockOption("待辦清單", ListChecks, "check checklist todo list", () => createList("check")),
  new BlockOption("引用", Quote, "blockquote quote", $createQuoteNode),
  new BlockOption("程式碼", CodeXml, "code", $createCodeNode),
  new BlockOption("分隔線", Minus, "hr rule divider", $createHorizontalRuleNode),
  new BlockOption("表格", Table2, "table grid", () => $createTableNodeWithDimensions(2, 2, { rows: true, columns: false }), true),
  new BlockOption("內嵌檢視", LayoutList, "view database inline", $createInlineViewNode, true),
  new BlockOption("來源引用", Link2, "source reference link file PDF embed 檔案 嵌入", () => $createSourceNode(null), true),
  ...Array.from({ length: maxBodyColumns - 1 }, (_, index) => {
    const count = index + 2;
    return new BlockOption(`${count} 欄`, [Columns2, Columns3, Columns4][index] ?? Columns4,
      `${count} columns ${count}欄 分欄 多欄 layout`, () => $createColumnList(count), false, true);
  }),
];

export function matchesBlockOption(option: { label: string; keywords: string }, query: string) {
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
  if (editor.isComposing() || !/^\/[\p{L}\p{N} -]*$/u.test(text)) return null;
  if ($currentParagraph()?.getTextContent() !== text) return null;
  return { leadOffset: 0, matchingString: text.slice(1), replaceableString: text };
};

export function BodySlashMenu({ parent }: { parent: HTMLElement }) {
  const [query, setQuery] = useState<{ text: string; rootLevel: boolean } | null>(null);
  const onQueryChange = useCallback((text: string | null) => {
    if (text === null) {
      setQuery(null);
      return;
    }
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
      options={options}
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
        if (!anchor.current || options.length === 0) return null;
        return createPortal(
          <ul className="body-slash-menu" role="listbox" aria-label="插入區塊">
            {options.map((option, index) => (
              <li
                aria-selected={selectedIndex === index}
                id={`typeahead-item-${index}`}
                key={option.key}
                ref={option.setRefElement}
                role="option"
                onMouseDown={event => event.preventDefault()}
                onMouseEnter={() => setHighlightedIndex(index)}
                onClick={() => selectOptionAndCleanUp(option)}
              >
                <span className="body-slash-icon"><option.Icon size={16} aria-hidden="true" /></span>
                {option.label}
              </li>
            ))}
          </ul>,
          anchor.current,
        );
      }}
    />
  );
}
