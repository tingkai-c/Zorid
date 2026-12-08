import { $applyNodeReplacement, $getState, $setState, createState, DecoratorNode, type LexicalNode, type SerializedLexicalNode } from "lexical";
import { isSourceRef, sourceHref, type SourceRef } from "./source";

const address = createState("source", {
  parse: (value): SourceRef | null => isSourceRef(value) ? value : null,
  isEqual: (a, b) => a === b || (!!a && !!b && sourceHref(a) === sourceHref(b)),
});

export class SourceNode extends DecoratorNode<null> {
  static getType() { return "source"; }
  static clone(node: SourceNode) { return new SourceNode(node.__key); }
  static importJSON(json: SerializedLexicalNode) {
    return $applyNodeReplacement(new SourceNode()).updateFromJSON(json);
  }
  createDOM() {
    const element = document.createElement("div");
    element.className = "source-block";
    element.contentEditable = "false";
    return element;
  }
  updateDOM() { return false; }
  isInline() { return false; }
  decorate() { return null; }
  getSource() { return $getState(this, address); }
  setSource(ref: SourceRef) {
    if (!isSourceRef(ref)) throw new TypeError("Invalid source reference");
    return $setState(this, address, ref);
  }
  getTextContent() {
    const ref = this.getSource();
    return ref ? sourceHref(ref) : "";
  }
}

export function $createSourceNode(ref: SourceRef | null): SourceNode {
  const node = $applyNodeReplacement(new SourceNode());
  return ref === null ? node : node.setSource(ref);
}

export const $isSourceNode = (node: LexicalNode | null | undefined): node is SourceNode => node instanceof SourceNode;
