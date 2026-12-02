# Accounts Overview

Chat and dev mode need a signed-in account. Supabase runs the sign-in and keeps each user's provider keys. Two Supabase Edge Functions hold the keys and call the providers for the page, so a saved key never comes back to the browser.

- [sign-in, sessions, dev-mode lock](sign-in.md) -- emailed codes, GitHub and Google, what needs an account, a session that ends
- [key store, credentials table, sealing](key-store.md) -- the table, encryption, the keys function, moving keys out of the browser
- [provider proxy, chat function, allowlist](proxy.md) -- what is forwarded and how, errors, limits
- [setup, environment, secrets](setup.md) -- the page's settings, the functions' secrets, the Supabase project's settings
