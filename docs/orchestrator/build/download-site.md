<!-- title: Download Site -->
<!-- keywords: download page, site/, Vercel, GitHub Releases, dmg links, setup guide -->
<!-- summary: The static page colleagues download the app from, where its links point, and how it is deployed. -->
# Download Site

`site/` is a static page, separate from the app, where people download the app for a Mac or a
Windows PC and set it up.
It has no build step and loads nothing from other sites.

## Files

| File | Holds |
|---|---|
| `site/index.html` | The page: the three download buttons (two Macs, Windows), the tools to install first, the install and first-run steps, and help |
| `site/style.css` | Its styles: dark first, light from the system setting or the header's toggle; IBM Plex type |
| `site/theme.js` | Applies the theme chosen with the toggle before the first paint (an inline script would break the content security policy) |
| `site/main.js` | Copy buttons on each command, the theme toggle, the Mac or Windows setup steps, and a "Matches this Mac" (or PC) mark on one download |
| `site/fonts/` | IBM Plex Sans 400, 500, 600 and Plex Mono 400, Latin subsets as WOFF2, with their licence (`OFL.txt`) |
| `site/icon.svg` | The browser tab's icon: IBM Bob's hard-hat mark, in its light colours, on a white tile; `favicon.ico` (16 and 32 pixels) and `apple-touch-icon.png` (180) are rendered from it for browsers without SVG icons. All three stay out of Git LFS (`.gitattributes`), like the fonts |
| `site/vercel.json` | Vercel settings: no framework, clean URLs, and a content security policy that allows only the site's own files |

The page works without `main.js`. The chip comes from the browser's architecture hint (Chrome and
Edge) or from a graphics renderer named `Apple M...`; nothing is taken to mean Intel except the hint.
A Windows visitor gets the Windows download marked and the Windows steps; a phone or a Linux
visitor gets a note instead. The setup steps carry `data-os="mac"` or `"win"`, and a switch above
them changes which show; without `main.js`, both do.

The toggles move rather than jump: a new theme spreads in a circle from the header's toggle (a view
transition; browsers without one fade the colours) while the moon and sun turn into each other; the
switch's highlight slides to the system picked and its steps rise into place; a help answer opens
to its height where the browser supports `::details-content`, else at once. With reduced motion
set, everything changes at once.

Bob Shell's step adds IBM's npm package, `@ibm/bob`, from the public registry
(`--registry=https://registry.npmjs.org/`) for when IBM's installer fails. Help says to add the same
option when npm answers `E401` or `E403`: a machine set to a private mirror, or one sending an old
login. The coding CLIs' commands, the same in the Mac and Windows steps, name Claude Code and OpenCode
in `--allow-scripts`: npm 11 skips an install script unless allowed, and theirs puts the native
program in place; help gives the commands that run it afterwards. Windows notes dev mode is new there.

The page follows the look of bob.ibm.com, with IBM Bob's hard-hat mark by its name (inline, in IBM's
dark or light colours for the theme): IBM Plex type, dark first, blue-to-violet gradient pills, a
centred hero over an illustration of the team, and feature rows in rounded cards whose pictures of
the app are drawn in HTML and SVG, not screenshots. The illustration and drawings follow the theme
through CSS variables. Everything it loads is its own (fonts from `fonts/`): the content security
policy allows nothing else.

## Download links

Each button links to
`https://github.com/dogepandaCodes/bob-orchestrator/releases/latest/download/<file>`, which serves the
file of that name from the newest published release. The names are the ones
`electron-builder.yml` gives the installers, `Orchestrator-arm64.dmg`, `Orchestrator-x64.dmg` and
`Orchestrator-Setup-x64.exe`, so the page never changes for a new version. Until a release is published, the buttons lead to
GitHub's 404 page.

To publish one, build the installers, then create a release with all three files attached:

```sh
npm run desktop:mac && npm run desktop:win
gh release create v1.1.0 release/Orchestrator-arm64.dmg release/Orchestrator-x64.dmg \
  release/Orchestrator-Setup-x64.exe --title "Orchestrator 1.1.0"
```

A draft or a pre-release is not "latest". Raise `version` in `package.json` before each build.

The app's **Open setup guide** button (`SETUP_URL` in `desktop/main.mjs`) opens the newest
release's page, so each release's notes carry the setup steps and a link to this site.
`gh release edit` changes them without a new build.

## Deploying on Vercel

1. Import the GitHub repository as a Vercel project.
2. Set **Root Directory** to `site` and **Framework Preset** to Other; leave the build command empty.
3. After the first deploy, add the domain under the project's **Domains** settings and set the DNS
   records Vercel shows.

Vercel deploys the production branch to the domain and other branches to preview addresses. The
page is not in the app's build: the dev server does not watch `site/`, and Tailwind does not scan it.

## Kept in step

`test/site.test.mjs` fails when:

- a button's file name differs from what `electron-builder.yml` builds;
- a file the page loads is missing from `site/`;
- an in-page link has no target;
- the macOS version the page asks for is not Electron's minimum (`LSMinimumSystemVersion`; skipped
  when Electron isn't downloaded).

## Known gaps

- The page names commands to install Bob Shell and the coding CLIs; they are copied from the Bob page
  and `mcp/term/clis.mjs` by hand, and no test compares them.

## See Also

- [desktop app](desktop-app.md) -- what the installers contain and how they are signed
- [scripts, toolchain](scripts-and-toolchain.md) -- `desktop:mac`, which builds them
- [accounts, setup](../accounts/setup.md) -- the email sender colleagues' sign-in codes need
