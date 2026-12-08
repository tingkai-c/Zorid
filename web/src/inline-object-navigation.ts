import { createContext } from "react";
import type { WorkspaceObject } from "@zorid/core";

export type OpenInlineObject = (
  item: WorkspaceObject,
  trigger: HTMLAnchorElement,
  updateRow: (item: WorkspaceObject) => void,
) => void;

export const OpenInlineObjectContext = createContext<OpenInlineObject | null>(null);
