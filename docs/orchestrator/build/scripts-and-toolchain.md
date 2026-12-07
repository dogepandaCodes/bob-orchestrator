<!-- title: Orchestrator Scripts and Toolchain -->
<!-- keywords: package scripts, pnpm, mise, Figma Make, toolchain -->
<!-- summary: The package scripts, pinned tool versions, and the Figma Make scripts that drive them. -->
# Orchestrator Scripts and Toolchain

## Package scripts

`package.json` names the package `figma-make-app` (product name `Orchestrator`), version `1.0.0`,
`"type": "module"`, private, with `main` set to the desktop app's entry, `desktop/main.mjs`.

| Script | Runs | Notes |
|---|---|---|
| `dev` | `vite` | Serves the source with hot reload and mounts the bridge; reads `.env.local` for the [accounts settings](../accounts/setup.md) |
| `build` | `vite build` | Output in `dist` (the Figma deploy scripts pass `--build-dir dist`) |
| `preview` | `vite preview` | Same host and port settings as `dev` |
| `format` | `oxfmt` | Formatter |
| `desktop` | `vite build`, then `electron .` with `ELECTRON_RUN_AS_NODE` removed | The [desktop app](desktop-app.md) from this checkout |
| `desktop:mac` | `vite build`, then `electron-builder --mac`, then removes the unpacked apps (`release/mac`, `release/mac-arm64`), which Spotlight and the Apps view would list beside the installed one | The Mac installers in `release/` |
| `desktop:win` | `vite build`, then `electron-builder --win` | The Windows installer in `release/` |

## Tool versions

`.mise.toml` pins `node = "22"` and `"npm:pnpm" = "10.34.3"`. The MCP server reads Bob's task
database with `node:sqlite`, imported on first use. The desktop app runs everything on the Node
inside Electron `45.3.4` (Node `24.22`), which has it.

## Figma Make scripts

The `.figma/make/` folder holds the scripts the Figma Make platform runs, all `bash` with
`set -euo pipefail`:

| Script | Command |
|---|---|
| `dev` | `pnpm run dev` |
| `install` | `pnpm install --prefer-offline --no-frozen-lockfile` |
| `format` | `pnpm run format -- "$@"` |
| `deploy` | `pnpm run build`, then `figma make deploy --build-dir dist` |
| `deploy-preview` | `pnpm run build --mode development`, then `figma make deploy-preview --build-dir dist` |
| `analyze-routes` | `figma-analyze routes "$@"` |
| `langserver` | `pnpm dlx --package=@vtsls/language-server@^0.3.0 vtsls --stdio` |

`dev.json` sets `installOn` to `package.json` and `pnpm-lock.yaml` (a change there reruns install
and restarts the dev server) and leaves `restartOn` empty. Its comments say `.mise.toml` and the
scripts themselves are always watched; that behavior belongs to Figma Make and is not shown here.

## Native module build

`node-pty` needs its install script. `package.json` allows it twice: `allowScripts` for npm
and `onlyBuiltDependencies` under `pnpm` for pnpm, each naming `node-pty`. `electron`'s script,
which downloads Electron itself, is allowed for npm only, so a pnpm install (Figma Make's) skips
the download; `node node_modules/electron/install.js` fetches it. The
terminal host also restores the execute bit on node-pty's prebuilt `spawn-helper` when it loads,
for installs where the script was skipped. See [dev mode, panes](../dev-mode/overview.md).

## Known gaps

- The lockfile (`lockfileVersion: '9.0'`) pins `vite` `8.0.5`; packages installed by another
  tool can differ from it, and nothing in the repository checks that they match.

## See Also

- [dependencies, versions](dependencies.md) -- every package and what uses it
- [vite config, TypeScript](vite-config.md) -- dev server and compiler settings
- [architecture, processes](../architecture/processes.md) -- what `dev` starts
