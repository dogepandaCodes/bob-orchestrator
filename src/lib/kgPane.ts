const STORAGE_KEY = "orchestrator.kgCollapsed.v1";
const COLLAPSED = "1";
const EXPANDED = "0";

/** True only when the stored value is exactly the collapsed flag; anything else is expanded. */
export function loadKgCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === COLLAPSED;
  } catch {
    return false;
  }
}

export function saveKgCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, collapsed ? COLLAPSED : EXPANDED);
  } catch {
    // Private windows and blocked site data both throw — the app still works
    // for the current session, the choice just will not persist.
  }
}
