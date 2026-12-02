const STORAGE_KEY = "orchestrator.dark.v1";
const DARK = "dark";
const LIGHT = "light";

/** True only when the stored value is exactly the dark flag; anything else is light. */
export function loadDark(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === DARK;
  } catch {
    return false;
  }
}

export function saveDark(dark: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, dark ? DARK : LIGHT);
  } catch {
    // Private windows and blocked site data both throw — the app still works
    // for the current session, the choice just will not persist.
  }
}
