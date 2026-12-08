import { useEffect, useId, useRef, useState } from "react";
import "./commands.css";

export interface WorkspaceCommand {
  id: string;
  label: string;
  keywords?: string[];
  run: () => void;
}

export function CommandMenu({ commands, disabled = false }: {
  commands: WorkspaceCommand[];
  disabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  const navigated = useRef(false);
  const listId = useId();
  const [term, setTerm] = useState("");
  const [active, setActive] = useState(0);
  const needle = term.trim().toLocaleLowerCase();
  const matches = commands.filter(command =>
    [command.label, command.id, ...(command.keywords ?? [])]
      .some(word => word.toLocaleLowerCase().includes(needle)),
  );

  function open() {
    if (!dialog.current || dialog.current.open) return;
    focusOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    navigated.current = false;
    setTerm("");
    setActive(0);
    dialog.current.showModal();
    input.current?.focus();
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (disabled || event.defaultPrevented || event.isComposing || event.repeat ||
          event.key !== "/" || event.altKey || event.ctrlKey || event.metaKey ||
          document.querySelector("dialog[open]")) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable ||
          target.closest("input, textarea, select, [role=textbox], [role=combobox]"))) return;
      event.preventDefault();
      open();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [disabled]);

  function choose(command: WorkspaceCommand) {
    navigated.current = !disabled;
    dialog.current?.close();
    if (!disabled) command.run();
  }

  function move(offset: number) {
    if (!matches.length) return;
    const next = (active + offset + matches.length) % matches.length;
    setActive(next);
    document.getElementById(listId + "-" + next)?.scrollIntoView({block: "nearest"});
  }

  return <>
    <button ref={trigger} type="button" className="command-trigger secondary" disabled={disabled}
      aria-haspopup="dialog" aria-keyshortcuts="/" onClick={open}>
      工作空間指令 <kbd aria-hidden="true">/</kbd>
    </button>
    <dialog ref={dialog} className="command-dialog" aria-label="工作空間指令"
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
      }}
      onClose={() => {
        if (navigated.current) return;
        const original = focusOrigin.current;
        if (original?.isConnected && original !== document.body) original.focus();
        else trigger.current?.focus();
      }}>
      <div className="command-search">
        <input ref={input} role="combobox" aria-expanded={true} aria-autocomplete="list"
          aria-controls={listId} aria-activedescendant={matches[active] ? listId + "-" + active : undefined}
          aria-label="搜尋指令" placeholder="搜尋指令…" value={term}
          onChange={e => {setTerm(e.target.value); setActive(0);}}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              move(e.key === "ArrowDown" ? 1 : -1);
            } else if (e.key === "Enter" && matches[active]) {
              e.preventDefault();
              choose(matches[active]);
            }
          }}/>
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>關閉</button>
      </div>
      <ul id={listId} role="listbox" aria-label="指令" className="command-results">
        {matches.map((command, index) => <li key={command.id} role="option"
          id={listId + "-" + index} aria-selected={active === index}
          onPointerMove={() => setActive(index)}
          onMouseDown={e => e.preventDefault()}
          onClick={() => choose(command)}>{command.label}</li>)}
      </ul>
      {matches.length === 0 && <p className="command-empty" role="status">沒有符合的指令</p>}
    </dialog>
  </>;
}
