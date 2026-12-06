import { useEffect, useState } from "react";

/**
 * Pushes and pull requests the orchestrator is waiting to be allowed
 * (mcp/approvals.mjs). They can come from the chat or from dev mode's CLI, so
 * the page asks the bridge every few seconds, wherever the user is.
 */

export interface Approval {
  id: string;
  action: "push" | "pull_request" | string;
  title: string;
  summary: string;
  details?: { label: string; value: string }[];
  items?: { label: string; list: string[] };
  body?: string;
  warning?: string;
  repo?: string;
  created: number;
  expires: number;
}

const API = "/bob-api/approvals";

let pending: Approval[] = [];
let available = true;
let timer: number | undefined;
const listeners = new Set<(a: Approval[]) => void>();

function publish(next: Approval[]) {
  pending = next;
  for (const fn of listeners) fn(pending);
}

async function poll() {
  window.clearTimeout(timer);
  try {
    const res = await fetch(API, { cache: "no-store" });
    if (res.status === 404) {
      // A bridge without approvals: nothing will ever wait here.
      available = false;
      return;
    }
    if (res.ok) publish(((await res.json()) as { approvals?: Approval[] }).approvals ?? []);
  } catch {
    // The bridge is restarting; ask again shortly.
  }
  schedule();
}

function schedule() {
  if (!available) return;
  timer = window.setTimeout(() => void poll(), document.visibilityState === "visible" ? 1_500 : 6_000);
}

/** The user's answer; the tool waiting on it carries on (or stops) at once. */
export async function answerApproval(id: string, allow: boolean): Promise<void> {
  const res = await fetch(`${API}/decide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, allow }),
  });
  const body = await res.json().catch(() => null);
  if (res.status === 404) {
    // Withdrawn meanwhile (the chat's Stop, or the time ran out).
    void poll();
    return;
  }
  if (!res.ok) throw new Error(body?.error ?? `The bridge answered ${res.status}.`);
  publish(body?.approvals ?? []);
}

if (typeof window !== "undefined") {
  void poll();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void poll();
  });
}

export function useApprovals(): Approval[] {
  const [a, setA] = useState(pending);
  useEffect(() => {
    listeners.add(setA);
    setA(pending);
    return () => {
      listeners.delete(setA);
    };
  }, []);
  return a;
}
