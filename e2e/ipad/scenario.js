(() => {
  const editor = () => document.querySelector('[contenteditable="true"][aria-label="正文"]');
  const blocks = () => Array.from(editor()?.querySelectorAll("[data-block-id]") ?? []);
  const composition = [];
  let secondID;

  async function until(check, label) {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      const value = check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(label);
  }

  function matches(expected) {
    return JSON.stringify(blocks().map(node => node.textContent)) === JSON.stringify(expected);
  }

  function caretID() {
    return getSelection()?.anchorNode?.parentElement?.closest("[data-block-id]")?.dataset.blockId;
  }

  window.zoridIPad = {
    async login(token) {
      const input = await until(() => document.querySelector('input[type="password"]'), "sign-in control");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, token);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const submit = await until(() => input.form?.querySelector('button[type="submit"]:enabled'), "sign-in submission");
      submit.click();
      await until(editor, "document editor");
      editor().focus();
      return true;
    },

    async prepare() {
      // The edit, composition and commit below use UIKit, while this creates
      // the starting paragraphs without depending on the software keyboard.
      const body = await until(editor, "document editor");
      body.focus();
      await until(() => blocks().length === 1, "empty starting block");
      document.execCommand("insertText", false, "研究方法");
      document.execCommand("insertParagraph");
      document.execCommand("insertText", false, "訪談提綱");
      await until(() => matches(["研究方法", "訪談提綱"]), "starting paragraphs");
      const [first, second] = blocks();
      secondID = second.dataset.blockId;
      const text = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode();
      getSelection().setBaseAndExtent(text, text.length, text, text.length);
      for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
        editor().addEventListener(type, () => composition.push(type));
      }
      return first.dataset.blockId;
    },

    async marked() {
      await until(() => composition.includes("compositionstart") && composition.includes("compositionupdate"), "native marked text events");
      if (composition.includes("compositionend") || caretID() !== secondID) throw new Error("marked text caret");
      return true;
    },

    async agentArrived() {
      await until(() => blocks()[1]?.textContent === "代理摘要", "agent insertion in WebView");
      if (composition.includes("compositionend") || caretID() !== secondID) throw new Error("caret changed during agent insertion");
      return true;
    },

    async committed() {
      await until(() => composition.includes("compositionend") && matches(["研究方法", "代理摘要", "訪談提綱補充"]), "committed text and agent insertion");
      if (caretID() !== secondID) throw new Error("committed text caret");
      const grip = await until(() => document.querySelector('button.body-gutter-grip[aria-expanded="false"]'), "undo control");
      grip.click();
      const undo = await until(() => {
        const buttons = document.querySelectorAll('[role="dialog"][aria-label="區塊操作"] button:enabled');
        return Array.from(buttons).find(button => button.textContent.trim() === "復原");
      }, "undo control");
      undo.click();
      await until(() => matches(["研究方法", "代理摘要", "訪談提綱"]), "local undo preserving agent text");
      return true;
    },
  };
})();
