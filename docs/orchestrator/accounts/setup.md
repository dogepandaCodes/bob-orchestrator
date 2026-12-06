<!-- title: Accounts Setup -->
<!-- keywords: Supabase project, environment, secrets, SMTP, OAuth, config.toml -->
<!-- summary: The page's settings, the functions' secrets and the Supabase project settings sign-in needs. -->
# Accounts Setup

The repository's `supabase` folder holds the project's migration, functions, settings and email
template; its README has the steps. This page lists what each part reads.

## The page

Read at build time from `.env.local` (any `.env*` file is ignored by git):

| Setting | Meaning |
|---|---|
| `VITE_SUPABASE_URL` | The project's API URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | The project's publishable key, safe in the page |
| `VITE_SUPABASE_ANON_KEY` | The legacy key, used when there is no publishable key |

Without the URL and a key, sign-in is off.

## The functions

| Secret | Meaning |
|---|---|
| `CREDENTIALS_KEY` | Required: 32 random bytes, base64; seals the keys |
| `ALLOWED_ORIGINS` | Optional, comma-separated: the only origins given CORS access; default any |
| `GATEWAY_HOSTS` | Optional, comma-separated: hosts a base URL may use; default `ibm.com` |

Supabase supplies the rest: the project URL, its secret key (the newer one when present, else
the service-role key) and its publishable key. A missing secret makes every call answer 503
naming it. Both functions check the caller themselves, so the platform's JWT check is off.

## The Supabase project

| Setting | Value |
|---|---|
| Site URL and redirect URLs | `http://localhost:8443`, `http://localhost:8444` (the desktop app, where GitHub and Google send the user's browser back) and the deployed address |
| Email code | 6 digits, valid 3600 seconds |
| Sign-in email | Carries the code (the template uses Supabase's token field); on the free plan the template can change only once a custom sender is set, and until then the email carries Supabase's default link |
| Email sender | A custom SMTP provider; Supabase's own only reaches the project's team, 2 per hour |
| GitHub, Google | Optional OAuth apps whose callback is the project's Auth callback URL |

## See Also

- [sign-in](sign-in.md) -- what the settings turn on
- [key store](key-store.md) -- what `CREDENTIALS_KEY` protects
- [build, scripts](../build/scripts-and-toolchain.md) -- the dev server that reads `.env.local`
