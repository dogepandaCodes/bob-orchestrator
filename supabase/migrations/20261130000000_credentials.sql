-- Each user's provider connections. The API key itself is sealed (AES-256-GCM)
-- by the `keys` function with a secret only the functions hold, so this table
-- never contains a usable key.
--
-- The browser has no access to this table at all: row-level security is on
-- with no policies, and the browser's roles hold no privileges on it. Only the
-- `keys` and `chat` functions, using the secret key, read or write it.

create table public.credentials (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('claude', 'chatgpt', 'gemini')),
  -- The request format the key speaks; behind a gateway it may not be the provider's own.
  wire text not null check (wire in ('anthropic', 'openai', 'gemini')),
  -- A gateway's base URL (ICA); null means the provider's own endpoint.
  base_url text check (base_url is null or base_url like 'https://%'),
  via text check (via is null or via = 'ica'),
  -- Anthropic organization-scoped keys name the workspace they run in.
  workspace_id text,
  key_ciphertext text not null,
  -- The key's last four characters, shown in place of the key.
  key_hint text not null check (char_length(key_hint) <= 4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);

alter table public.credentials enable row level security;
revoke all on table public.credentials from anon, authenticated;

comment on table public.credentials is
  'Provider API keys, sealed. Read and written only by the keys and chat Edge Functions.';
