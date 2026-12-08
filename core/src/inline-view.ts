import {
  $applyNodeReplacement,
  $getState,
  $setState,
  createState,
  DecoratorNode,
  type LexicalNode,
  type SerializedLexicalNode,
} from "lexical";
const tabs = createState("viewIds", {
  parse(value): string[] {
    return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : [];
  },
  isEqual: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
});
export class InlineViewNode extends DecoratorNode<null> {
  static getType() {
    return "inline-view";
  }
  static clone(node: InlineViewNode) {
    return new InlineViewNode(node.__key);
  }
  static importJSON(json: SerializedLexicalNode) {
    return $createInlineViewNode().updateFromJSON(json);
  }
  createDOM() {
    const element = document.createElement("div");
    element.className = "inline-view-block";
    element.contentEditable = "false";
    return element;
  }
  updateDOM() {
    return false;
  }
  isInline() {
    return false;
  }
  decorate() {
    return null;
  }
  getViews() {
    return $getState(this, tabs);
  }
  setViews(ids: string[]) {
    return $setState(this, tabs, [...new Set(ids)]);
  }
}
export const $createInlineViewNode = () => $applyNodeReplacement(new InlineViewNode());
export const $isInlineViewNode = (node: LexicalNode | null | undefined): node is InlineViewNode =>
  node instanceof InlineViewNode;
