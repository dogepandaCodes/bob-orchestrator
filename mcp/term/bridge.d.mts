// Types for bridge.mjs, which vite.config.ts imports.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export interface HackerCli {
  name: string;
  installed: boolean;
  install: string;
  auth: ("ica" | "login")[];
  agentKey: string | null;
}

export interface HackerSession {
  open: boolean;
  [key: string]: unknown;
}

export function hackerStatus(): Promise<{ clis: Record<string, HackerCli>; session: HackerSession }>;
export function openHacker(repo: string, body: { cli: string; auth: unknown; appearance?: unknown; resume?: string }): Promise<HackerSession>;
export function closeHacker(): Promise<HackerSession>;
export function setHackerModel(model: string): Promise<HackerSession>;
export function pipeUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void>;
