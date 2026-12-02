/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The Supabase project's API URL; sign-in and saved keys are off without it. */
  readonly VITE_SUPABASE_URL?: string;
  /** The project's publishable key (sb_publishable_…), safe in the page. */
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** The legacy anon key, used when there is no publishable key. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
