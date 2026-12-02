/**
 * How dev mode lays out its terminals: "grid" puts the top pane over the team
 * in two rows of two; "focus" gives the top pane all the room and shrinks the
 * rest to their title bars in one row along the bottom.
 */
export type PaneLayout = "grid" | "focus";

const STORAGE_KEY = "orchestrator.paneLayout.v1";

/** The layout picked last in this browser; the grid when none was. */
export function loadPaneLayout(): PaneLayout {
  try {
    return localStorage.getItem(STORAGE_KEY) === "focus" ? "focus" : "grid";
  } catch {
    return "grid";
  }
}

export function savePaneLayout(layout: PaneLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, layout);
  } catch {
    // Private windows and blocked site data throw: the layout holds until reload.
  }
}
