<!-- title: Sign-In and Sessions -->
<!-- keywords: sign in, email code, GitHub, Google, session, lock, Supabase Auth -->
<!-- summary: How users sign in, what needs an account, and what happens when a session ends. -->
# Sign-In and Sessions

Sign-in is Supabase Auth. The sidebar's button opens the sign-in dialog, or the sign-out
confirmation when signed in; its tooltip names the account.

## Methods

| Method | Offered | Flow |
|---|---|---|
| Email code | Always | Enter the address, get a 6-digit code (valid 1 hour), enter it; the first sign-in creates the account |
| GitHub | When the project turns it on | The page leaves for GitHub and comes back to its own address signed in; in the desktop app, GitHub opens in the user's browser (below) |
| Google | When the project turns it on | As GitHub |

The page reads which providers are on from Supabase Auth's public settings. A new code can be
sent after 60 seconds. An email that carries Supabase's default link instead of a code signs in
when the link is opened in the same browser; see [setup](setup.md). A refused OAuth sign-in comes back with the reason, shown in the dialog.

| Supabase says | The dialog says |
|---|---|
| Token expired or invalid | The code is wrong or has expired |
| Email address not authorized | The project can only email its team until it has an email sender |
| Error sending confirmation (or magic link) email | Its sender can't reach this address yet (a test sender such as `onboarding@resend.dev` reaches one address); with GitHub or Google on, to use one instead, which makes the account without an email |
| Sign-ups not allowed | New sign-ups are turned off |
| Rate limited | Wait a minute (or Supabase's own wait, when it names one) |

## GitHub and Google in the desktop app

Inside the app's window a provider's page gets none of a browser's sign-in help: no passkeys or
Touch ID, no saved passwords, no session already open, and Google refuses embedded windows. So the
page (when its user agent names Electron) signs in through the user's own browser, with
`mcp/web/signin.mjs` in the app's server:

1. The page posts `/app-auth/start`; the server waits for one sign-in, up to 10 minutes.
2. The page asks Supabase for the provider's address without leaving (`skipBrowserRedirect`), which
   keeps the PKCE verifier in the window, and opens the address in the browser.
3. The dialog says to finish in the browser, with **Open the sign-in page again** and **Cancel**.
4. The provider sends the browser back to the same redirect URL as before. While a sign-in waits,
   the server takes a page load carrying `code` (or `error`), sends the browser on to
   `/app-auth/done` ("You're signed in. Go back to Orchestrator."), hands the code to the page waiting
   on `/app-auth/wait`, and brings the app's window forward.
5. The page trades the code for a session. Only the window's verifier can, so a code from anywhere
   else signs nobody in.

A newer start replaces one still waiting. The `/app-auth` routes pass the same local-only checks as
the bridge.

## What needs an account

| Action | Signed out |
|---|---|
| Chat | Home shows "Sign in to chat"; the dialog opens from there |
| Connecting a provider | The dialog opens first, then the connect dialog |
| Dev mode | The dialog opens first, then the launcher; without sign-in set up at all, dev mode needs no account |
| Bob page, Context page | Open |

Signing in carries on with what asked for it. The session lives in this browser, refreshed by
Supabase. Signing out ends it in this browser only, and clears the connections and the chat on
screen.

## A session that ends

A session ended elsewhere (signed out on another device, a time limit on the project) is noticed
when the server turns it away:

- a call to the app's server answers 401, and the page then asks Supabase;
- the page asks Supabase on returning to the tab and every 5 minutes, at most every 15 seconds;
- a refresh is refused once the access token has expired.

Supabase's answer of 401 or 403 ends the session in this browser. What was on screen stays:

| Where | After the session ends |
|---|---|
| Chat | The thread stays; the composer becomes "Your session ended. Sign in to keep chatting." |
| Dev mode | The workspace stays, marked inert, with a card saying the session ended; typing is dropped before it reaches the host |

The terminals keep running in the host, so the orchestrator and its Bob team carry on. Signing
in again removes the lock. Signing out here with dev mode open shows the same lock, titled
"You're signed out".

## Without sign-in set up

With no Supabase settings in the page, the dialog says sign-in is not set up and names the
two settings; see [setup](setup.md). Chat cannot send, since the keys live on the server.

## Known defects

- The session tokens sit in `localStorage`, readable by any script on the page's origin. Such a
  script can act as the user until the session ends, but cannot read a saved key.
- The dialog's line about the Terms and Privacy Policy links to nothing.

These are security-sensitive; route follow-up through the security process.

## See Also

- [key store](key-store.md) -- what an account keeps
- [dev mode, workspace](../dev-mode/workspace.md) -- the workspace the lock covers
- [web app, shell](../web-app/shell-and-navigation.md) -- the sidebar button
