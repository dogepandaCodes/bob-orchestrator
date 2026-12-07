# Accounts: Supabase setup

Sign-in and saved provider keys run on a Supabase project. This folder holds the database
migration, two Edge Functions, the Auth settings and the sign-in email. Until the project exists,
the app's sign-in dialog says sign-in isn't set up, and chat can't send. Dev mode still works.

How it works: [docs/orchestrator/accounts](../docs/orchestrator/accounts/overview.md).

## 1. Project and page settings

1. Create a project at supabase.com (the free plan is enough to start).
2. From Project Settings, API Keys, copy the project URL and the **publishable** key.
3. Create `.env.local` in the repository root (git ignores it):

   ```
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```

4. Restart the dev server so it reads them.

Never put the secret (or service-role) key in `.env.local`: everything there reaches the page.

## 2. Database and functions

With the Supabase CLI (`brew install supabase/tap/supabase`), from the repository root:

```
supabase login
supabase link --project-ref <project-ref>
supabase db push                                   # creates the credentials table
supabase secrets set CREDENTIALS_KEY="$(openssl rand -base64 32)"
supabase functions deploy keys
supabase functions deploy chat
```

`CREDENTIALS_KEY` seals every saved key. Changing it later makes the saved keys unreadable; each
provider would then need connecting again. Optional secrets:

- `ALLOWED_ORIGINS`: comma-separated origins allowed to call the functions, e.g.
  `http://localhost:8443,https://your-domain`. Default: any origin.
- `GATEWAY_HOSTS`: hosts a saved base URL may use. Default: `ibm.com` (the ICA gateways).

## 3. Auth settings (dashboard)

- **Authentication, URL Configuration**: Site URL `http://localhost:8443`; add it, and later your
  deployed address, to the redirect URLs.
- **Authentication, Emails, Templates**: in both "Magic link" and "Confirm signup", use the
  contents of `templates/magic_link.html`, so the email carries a 6-digit code. On the free plan
  Supabase allows this only once a custom SMTP sender is connected (next item); until then the
  emails carry Supabase's default sign-in link, which works when opened in the same browser.
- **Authentication, Emails, SMTP**: connect a sender (Resend, Postmark, AWS SES...) on a domain
  you own. Supabase's built-in sender only emails your project's team members, 2 an hour: enough
  to try it with your own address, not for users. Then raise the email limit under
  Authentication, Rate Limits. With Resend: host `smtp.resend.com`, port 465, username `resend`,
  password a Resend API key (sending access). Its test sender `onboarding@resend.dev` delivers
  only to the address the Resend account was made with; others need a verified domain. Until then
  a new address gets "Error sending confirmation email" (the app says its sender can't reach the
  address yet), while your own still signs in.

  Without a domain, a Gmail account made for the app works for a small team: turn on its 2-Step
  Verification (app passwords need it), create an app password at
  myaccount.google.com/apppasswords while signed in as that account, then use host
  `smtp.gmail.com`, port 465, the Gmail address as both username and sender, and the app password
  without its spaces. Supabase warns that Gmail is a personal provider; it sends about 500 emails a
  day. A login Gmail refuses fails every email, your own included ("Error sending magic link email").

`supabase config push --project-ref <project-ref>` can set the URLs, code settings and templates
from `config.toml` instead; it changes only what the file declares. Preview it first with
`supabase config diff --project-ref <project-ref>`.

## 4. GitHub sign-in (free)

1. github.com, Settings, Developer settings, OAuth Apps, New OAuth App.
2. Homepage URL `http://localhost:8443`; callback URL
   `https://<project-ref>.supabase.co/auth/v1/callback`.
3. Paste the client ID and a new client secret into Supabase, Authentication, Sign In / Providers,
   GitHub, and turn it on. The button appears in the app's dialog by itself.

## 5. Google sign-in (free, optional)

1. Google Cloud console: create a project; APIs & Services, OAuth consent screen: External, with
   only the `openid`, `email` and `profile` scopes.
2. Credentials, Create OAuth client ID, Web application; authorized redirect URI: the same Supabase
   callback URL as GitHub's.
3. Publish the consent screen (Testing to In production), or only listed test users can sign in.
4. Paste the client ID and secret into Supabase's Google provider and turn it on.

Apple sign-in needs the paid Apple Developer Program and isn't wired.

## 6. Try it

Reload the app and sign in. If this browser still has keys from before sign-in, the app offers
to move them to your account.

Sessions last until signed out unless the project sets a time limit (Authentication, Sessions;
paid plans). When a session ends, dev mode stays on screen, locked until you sign in again.
