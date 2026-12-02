import type { ITheme } from "@xterm/xterm";
import { shellPalette } from "../../mcp/term/shellTheme.mjs";
import { PROVIDERS, type ProviderId } from "./themes";

/**
 * Dev mode's terminal colours: plain terminals, dark or light with the app,
 * never tinted with the app's own colours. The programs bring their own design
 * (Claude Code's themes, Bob Shell's); they ask the terminal for its
 * background at start and pick their light or dark version from it. The host
 * answers with these colours (TermAppearance), so that choice follows the app.
 *
 * Dark is the original look: a navy orchestrator pane, near-black Bob panes,
 * xterm's own ANSI colours. Light is its counterpart: a white Bob pane, the
 * orchestrator a faint cool tint, ANSI colours that read on a light background.
 *
 * The orchestrator's shell takes the look of its provider instead when that is
 * known (leadLook): Claude orange, GPT green, Gemini blue, from the palette
 * the host shares (mcp/term/shellTheme.mjs). Only the colours change there;
 * the ANSI colours are the original's.
 */
export type PaneKind = "orchestrator" | "bob";
type PaneTheme = ITheme & { background: string; foreground: string };

/** xterm's own ANSI colours are made for a dark background; these read on a light one (GitHub Light's). */
const LIGHT_ANSI: ITheme = {
  black: "#24292f",
  red: "#cf222e",
  green: "#116329",
  yellow: "#4d2d00",
  blue: "#0969da",
  magenta: "#8250df",
  cyan: "#1b7c83",
  white: "#6e7781",
  brightBlack: "#57606a",
  brightRed: "#a40e26",
  brightGreen: "#1a7f37",
  brightYellow: "#633c01",
  brightBlue: "#218bff",
  brightMagenta: "#a475f9",
  brightCyan: "#3192aa",
  brightWhite: "#8c959f",
};

const PANES: Record<"dark" | "light", Record<PaneKind, PaneTheme>> = {
  dark: {
    orchestrator: { background: "#141a29", foreground: "#e6e9f0", cursor: "#f5c451", selectionBackground: "#33415c" },
    bob: { background: "#161616", foreground: "#dcdcdc", cursor: "#9cdcfe", selectionBackground: "#3a3d41" },
  },
  light: {
    orchestrator: { background: "#f6f8fc", foreground: "#1f2328", cursor: "#b7791f", selectionBackground: "#cfdcf2", ...LIGHT_ANSI },
    bob: { background: "#ffffff", foreground: "#1f2328", cursor: "#0969da", selectionBackground: "#d0d7de", ...LIGHT_ANSI },
  },
};

/**
 * The frames around the terminals, to match them. The orchestrator's is gold
 * (its provider's accent when that is known, see leadLook), the Bob panes' IBM
 * blue (Bob is IBM's): a border, a soft ring, the tab label.
 */
const CHROME = {
  dark: {
    tabBar: "#1f1f1f",
    tabText: "#bdbdbd",
    tabLabel: "#78a9ff",
    tabActive: "#2d2d2d",
    tabActiveText: "#78a9ff",
    leadBorder: "#f5c451",
    leadRing: "rgba(245,196,81,0.12)",
    blue: "#4589ff",
    blueRing: "rgba(69,137,255,0.16)",
    leadBar: "#1b2236",
    leadTitle: "#f5c451",
    leadText: "#c9cfdc",
    leadDim: "#8b93a7",
    meterTrack: "rgba(255,255,255,0.12)",
    meterFill: "#9aa3b8",
    warn: "#f5a524",
    danger: "#ff6369",
  },
  light: {
    tabBar: "#f0f1f3",
    tabText: "#57606a",
    tabLabel: "#0f62fe",
    tabActive: "#ffffff",
    tabActiveText: "#0f62fe",
    leadBorder: "#d9a520",
    leadRing: "rgba(245,196,81,0.12)",
    blue: "#0f62fe",
    blueRing: "rgba(15,98,254,0.12)",
    leadBar: "#e8edf7",
    leadTitle: "#8a5a00",
    leadText: "#4b5563",
    leadDim: "#6b7280",
    meterTrack: "rgba(0,0,0,0.12)",
    meterFill: "#8c959f",
    warn: "#b45309",
    danger: "#c62828",
  },
};

export interface TermThemes {
  dark: boolean;
  panes: Record<PaneKind, PaneTheme>;
  chrome: (typeof CHROME)["dark"];
}

/** Dark when the app is: its dark mode, or a provider theme with no light version (Gemini). */
export function termThemes(provider: ProviderId, dark: boolean): TermThemes {
  const isDark = dark || !PROVIDERS[provider].supportsLight;
  const mode = isDark ? "dark" : "light";
  return { dark: isDark, panes: PANES[mode], chrome: CHROME[mode] };
}

/**
 * The orchestrator's pane and frame. With the provider of its shell known, the
 * provider's colours (its ANSI colours stay) and accent; else the original
 * neutral look, gold border included.
 */
export function leadLook(t: TermThemes, shell: ProviderId | null): { pane: PaneTheme; chrome: TermThemes["chrome"] } {
  const p = shell && shellPalette(shell, t.dark);
  if (!p) return { pane: t.panes.orchestrator, chrome: t.chrome };
  return {
    pane: { ...t.panes.orchestrator, ...p.terminal },
    chrome: { ...t.chrome, leadBorder: p.accent, leadRing: p.ring, leadBar: p.bar, leadTitle: p.title, leadText: p.text, leadDim: p.dim },
  };
}

/**
 * What the host needs to answer colour queries: { dark, panes: { kind: { background, foreground } } }.
 * Only the stable base, never a provider's colours: the host works the orchestrator's provider out
 * itself, for each start, and answers with this base when it has none.
 */
export function termAppearance(t: TermThemes) {
  const pick = (k: PaneKind) => ({ background: t.panes[k].background, foreground: t.panes[k].foreground });
  return { dark: t.dark, panes: { orchestrator: pick("orchestrator"), bob: pick("bob") } };
}
export type TermAppearance = ReturnType<typeof termAppearance>;
