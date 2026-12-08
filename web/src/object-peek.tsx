import { Dialog } from "@base-ui/react/dialog";
import { Maximize2, X } from "lucide-react";
import { useRef } from "react";
import type { WorkspaceObject } from "@zorid/core";
import { ObjectPage, type ObjectPageWorkspace } from "./object-page";
import { Button } from "./ui/button";
import "./object-peek.css";

export function ObjectPeek({
  workspace, item, trigger, error, open, restoreFocus, close, closed, expand, update, titleSaved,
}: {
  workspace: ObjectPageWorkspace;
  item: WorkspaceObject;
  trigger: HTMLAnchorElement;
  error: string;
  open: boolean;
  restoreFocus: boolean;
  close: () => void;
  closed: () => void;
  expand: (item: WorkspaceObject) => void;
  update: (item: WorkspaceObject) => void;
  titleSaved: (item: WorkspaceObject) => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) close(); }}
      onOpenChangeComplete={next => { if (!next) closed(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="object-peek-backdrop" />
        <Dialog.Popup className="object-peek" data-navigating={!open && !restoreFocus || undefined} initialFocus={closeButton}
          finalFocus={() => restoreFocus && trigger.isConnected ? trigger : false}>
          <Dialog.Title className="visually-hidden">{item.title}</Dialog.Title>
          <div className="object-peek-tools">
            <Dialog.Close render={<Button ref={closeButton} variant="ghost" iconOnly
              aria-label="關閉側邊預覽" title="關閉側邊預覽" />}>
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
            <Button variant="ghost" iconOnly aria-label="開啟完整頁面" title="開啟完整頁面"
              onClick={() => expand(item)}>
              <Maximize2 size={16} aria-hidden="true" />
            </Button>
          </div>
          {(open || restoreFocus) && (error
            ? <p className="error object-peek-error" role="alert">{error}</p>
            : <ObjectPage key={item.id} workspace={workspace} item={item} update={update} titleSaved={titleSaved} />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
