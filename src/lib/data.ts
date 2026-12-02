import type { ProviderId } from "./themes";

export interface UsageLimit {
  label: string;
  used: number;
  total: number;
  reset: string;
}

export interface Connection {
  id: ProviderId;
  plan: string;
  keyMask: string;
  limits: UsageLimit[];
}

export const CONNECTIONS: Connection[] = [
  {
    id: "claude",
    plan: "Max 20×",
    keyMask: "sk-ant-•••••••••••••••4c1a",
    limits: [
      { label: "5h limit", used: 34, total: 100, reset: "Resets in 2h 14m" },
      { label: "Monthly", used: 61, total: 100, reset: "Resets Oct 1" },
    ],
  },
  {
    id: "chatgpt",
    plan: "Pro",
    keyMask: "sk-•••••••••••••••••9f02",
    limits: [
      { label: "5h limit", used: 78, total: 100, reset: "Resets in 41m" },
      { label: "Weekly", used: 92, total: 100, reset: "Resets Mon 12:00 AM" },
    ],
  },
];

// Fallback usage profile for providers connected at runtime that don't ship
// with preset dashboard data (e.g. a freshly connected Gemini).
const DEFAULT_LIMITS: Record<ProviderId, UsageLimit[]> = {
  claude: [
    { label: "5h limit", used: 0, total: 100, reset: "Resets in 5h" },
    { label: "Monthly", used: 0, total: 100, reset: "Resets Oct 1" },
  ],
  chatgpt: [
    { label: "5h limit", used: 0, total: 100, reset: "Resets in 5h" },
    { label: "Weekly", used: 0, total: 100, reset: "Resets Mon 12:00 AM" },
  ],
  gemini: [
    { label: "5h limit", used: 0, total: 100, reset: "Resets in 5h" },
    { label: "Daily", used: 0, total: 100, reset: "Resets at midnight" },
  ],
};

const PLAN_DEFAULT: Record<ProviderId, string> = {
  claude: "Free",
  chatgpt: "Free",
  gemini: "Free",
};

export function getConnection(id: ProviderId): Connection {
  const preset = CONNECTIONS.find((c) => c.id === id);
  if (preset) return preset;
  return {
    id,
    plan: PLAN_DEFAULT[id],
    keyMask: "••••••••••••••••",
    limits: DEFAULT_LIMITS[id],
  };
}

export function barColor(pct: number): string {
  if (pct >= 85) return "#e5484d";
  if (pct >= 60) return "#e2a336";
  return "#3aa676";
}

export interface Trace {
  tool: string;
  result: string;
}

export interface Msg {
  role: "user" | "assistant";
  text: string;
  trace?: Trace; // Bob trace shown before an assistant reply
  // Provider that produced this assistant message. Only the avatar icon
  // reflects it — the theme stays on the session's most recent provider.
  provider?: ProviderId;
}

export const THREAD: Msg[] = [
  {
    role: "user",
    text: "The login form on AI Tools 3.0 keeps 400ing. What does /api/login actually expect now?",
  },
  {
    role: "assistant",
    text: "Let me ask Bob for the current contract instead of guessing at the shape.",
    trace: {
      tool: "Bob · get_endpoint_contract(/api/login)",
      result:
        "POST → { email: string, token: string } · 200 { session } · 401 invalid · 419 stale_csrf",
    },
  },
  {
    role: "assistant",
    text: "The endpoint no longer accepts `password` directly — it expects a short-lived `token` field, and it will 400 on the legacy `password` key. Your form is still posting the old shape. Swap the field name and it should clear.",
  },
  {
    role: "user",
    text: "Got it. Are there other callers still on the old shape?",
  },
  {
    role: "assistant",
    text: "Checking every component that calls this route.",
    trace: {
      tool: "Bob · search_endpoints(login)",
      result: "3 callers · LoginForm.tsx · authClient.ts · e2e/login.spec.ts",
    },
  },
  {
    role: "assistant",
    text: "Three: `LoginForm.tsx`, `authClient.ts`, and the `e2e/login.spec.ts` fixture. The client helper is the safe one to fix first — both UI and tests flow through it.",
  },
];
