export type ShellProvider = "claude" | "chatgpt" | "gemini";

export interface ShellPalette {
  terminal: { background: string; foreground: string; cursor: string; selectionBackground: string };
  accent: string;
  ring: string;
  bar: string;
  title: string;
  text: string;
  dim: string;
}

export function providerOfText(text: string): ShellProvider | null;
export function providerOfCli(cli: string | undefined | null, model?: string | null): ShellProvider | null;
export function shellPalette(provider: string, dark: boolean): ShellPalette | null;
