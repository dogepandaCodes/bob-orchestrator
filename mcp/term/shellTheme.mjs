/**
 * Which provider an orchestrator shell wears, and the colours it wears, in one
 * place for the page (lib/termTheme.ts, the workspace's lead pane, the model
 * classifier) and the terminal host (pane.mjs, host.mjs), so the pane the page
 * draws and the colours the host reports to the CLI never disagree.
 * No imports: it runs in both.
 */

/**
 * A gateway serves one mixed catalog, so a model id or label is sorted into
 * one of three providers or left out. Matches anywhere in the text, so
 * vendor-prefixed ids like `anthropic/claude-sonnet-5` sort as bare ones do.
 */
const RULES = [
  ["claude", /claude|anthropic/i],
  ["gemini", /gemini|google/i],
  // Anchored: a bare `o\d` anywhere would catch unrelated names.
  ["chatgpt", /(^|[/:])(gpt|o\d|chatgpt)\b|\bopenai\b/i],
];

// Open-weight models that borrow an OpenAI or Google name but are not served
// by that vendor's own API, and should not wear its badge.
const NOT_FIRST_PARTY = /gpt-oss|gemma/i;

/** "claude", "gemini" or "chatgpt" for a model's id and label text; null for any other (IBM Granite, Llama, Mistral...). */
export function providerOfText(text) {
  if (NOT_FIRST_PARTY.test(text)) return null;
  for (const [provider, pattern] of RULES) {
    if (pattern.test(text)) return provider;
  }
  return null;
}

/**
 * The provider behind the orchestrator's CLI: Claude Code is Claude and Codex
 * is ChatGPT whatever model they run; OpenCode serves any model, so the model
 * decides. Null when that is not known.
 */
export function providerOfCli(cli, model) {
  if (cli === "claude") return "claude";
  if (cli === "codex") return "chatgpt";
  return cli === "opencode" && model ? providerOfText(String(model)) : null;
}

/**
 * Per provider and mode: the terminal's colours (a CLI's own palette is
 * inspired by these; ANSI colours stay as they are) and the lead pane's
 * frame: its border `accent` and soft `ring`, and its header's `bar`, `title`,
 * `text` and `dim`. Accents: Claude orange, GPT green, Gemini blue.
 */
const SHELLS = {
  claude: {
    dark: {
      terminal: { background: "#1f1d1a", foreground: "#f0ece0", cursor: "#d97757", selectionBackground: "#4a3d33" },
      accent: "#d97757",
      ring: "rgba(217,119,87,0.16)",
      bar: "#2a2622",
      title: "#d97757",
      text: "#d6cfc2",
      dim: "#9a9082",
    },
    light: {
      terminal: { background: "#f5f1e6", foreground: "#2b2a27", cursor: "#c96442", selectionBackground: "#e4d5c7" },
      accent: "#c96442",
      ring: "rgba(201,100,66,0.14)",
      bar: "#ebe2d0",
      title: "#a8472a",
      text: "#4b463d",
      dim: "#6f675b",
    },
  },
  chatgpt: {
    dark: {
      terminal: { background: "#101010", foreground: "#ececec", cursor: "#19c37d", selectionBackground: "#2a3a33" },
      accent: "#19c37d",
      ring: "rgba(25,195,125,0.16)",
      bar: "#1a1a1a",
      title: "#19c37d",
      text: "#c9c9c9",
      dim: "#8a8a8a",
    },
    light: {
      terminal: { background: "#fafafa", foreground: "#1a1a1a", cursor: "#0d8f6f", selectionBackground: "#cfe7dd" },
      accent: "#0d8f6f",
      ring: "rgba(13,143,111,0.14)",
      bar: "#eeeeee",
      title: "#0a6e55",
      text: "#4b4b4b",
      dim: "#6b6b6b",
    },
  },
  gemini: {
    dark: {
      terminal: { background: "#131314", foreground: "#e3e3e3", cursor: "#8ab4f8", selectionBackground: "#2f4468" },
      accent: "#8ab4f8",
      ring: "rgba(138,180,248,0.16)",
      bar: "#1e1f20",
      title: "#8ab4f8",
      text: "#c4c7c5",
      dim: "#8e918f",
    },
    light: {
      terminal: { background: "#f8fafd", foreground: "#1f1f1f", cursor: "#1a73e8", selectionBackground: "#d3e3fd" },
      accent: "#1a73e8",
      ring: "rgba(26,115,232,0.14)",
      bar: "#e8eef9",
      title: "#1a56c4",
      text: "#444746",
      dim: "#6b6f73",
    },
  },
};

/** The shell palette of a provider in dark or light; null for a provider it has none for (the original neutral look then applies). */
export function shellPalette(provider, dark) {
  return SHELLS[provider]?.[dark ? "dark" : "light"] ?? null;
}
