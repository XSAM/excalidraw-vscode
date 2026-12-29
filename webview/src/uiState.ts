import { useRef } from "react";
import type { AppState } from "@excalidraw/excalidraw/types";
import { vscode } from "./vscode.ts";

const KEYS = [
  "openSidebar",
  "defaultSidebarDockedPreference",
  "viewModeEnabled",
] as const;

/** The parts of the UI that newly opened files take over from the last one. */
export type UIState = Partial<Pick<AppState, (typeof KEYS)[number]>>;

const SEARCH_TAB = "search";

/** Reports UI changes made by the user, for the next file that is opened. */
export function useRememberUIState(
  initial: UIState,
  // Set for files that can only be viewed, where the mode is not a choice
  isViewModeForced: boolean
) {
  const previous = useRef(initial);

  return (appState: AppState) => {
    const changes: UIState = {};
    for (const key of KEYS) {
      if (key === "viewModeEnabled" && isViewModeForced) continue;
      // Searching is about the current file only
      if (key === "openSidebar" && appState.openSidebar?.tab === SEARCH_TAB) {
        continue;
      }
      const before = previous.current[key] || null;
      const after = appState[key] || null;
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        Object.assign(changes, { [key]: appState[key] });
      }
    }
    if (!Object.keys(changes).length) return;
    previous.current = { ...previous.current, ...changes };
    // Files in the background change too, e.g. they open the library when it
    // is edited elsewhere
    if (document.hasFocus()) {
      vscode.postMessage({ type: "ui-state-change", state: changes });
    }
  };
}
