<!-- title: Orchestrator Vite and TypeScript Configuration -->
<!-- keywords: vite.config.ts, dev server, plugins, tsconfig, site.json -->
<!-- summary: Dev-server, build, plugin and compiler settings in vite.config.ts and tsconfig.json. -->
# Orchestrator Vite and TypeScript Configuration

## Server and build settings

All values are set in `vite.config.ts`.

| Setting | Value |
|---|---|
| `base` | `<FIGMA_PUBLIC_URL>/` when `FIGMA_PUBLIC_URL` is set, else `/` |
| `server.host`, `preview.host` | `FIGMA_DEV_SERVER_HOST`, else `0.0.0.0` (every interface) |
| `server.port`, `preview.port` | `PORT`, else `8443` |
| `server.strictPort` | `true`: fail rather than pick another port |
| `server.watch.ignored` | Figma's folder, `docs/` (the page never imports it), the build output `dist/` and `release/`, so building the desktop app doesn't reload the page, and the separate [download site](download-site.md), `site/` |
| `build.sourcemap`, `build.minify` | Inline source maps and no minifying with `--mode development`; otherwise no maps and minified |
| `resolve.alias` | `@` points at the app's source folder |

## Plugins, in order

| Plugin name | Serve only | Does |
|---|---|---|
| `@vitejs/plugin-react` | no | React and fast refresh |
| `@tailwindcss/vite` | no | Tailwind CSS v4 |
| `figma-site-configuration` | no | Fills `index.html` slots from `.figma/make/site.json`; serves and emits `robots.txt` when `robots.index` is `false` |
| `figma-error-overlay-replay` | yes | Resends the last build error to a browser that connects later |
| `figma-react-refresh-boundary-fallback` | yes | Full reload when a module stops defining a React Refresh boundary |
| `figma-make-kit` | yes | Serves `/.figma/make/kit.html` with a registry of `*.stories.*` files |
| `bob-bridge` | yes | Mounts the bridge, `mcp/web/api.mjs` (`/bob-api`, the terminal WebSocket, `/ica-gw`), loaded on first use; retires its MCP server copy when a server `.mjs` file changes, and tells the page when the bridge's own files change (`api.mjs` and what it loads: the terminal host's client, the remote connection's modules, `approvals.mjs`); see [bridge](../bridge/overview.md) |

## Site configuration

`.figma/make/site.json` sets the `title` `Orchestrator`, a `description` and `robots.index: false`,
so the page gets `noindex, nofollow` and a disallow-all `robots.txt`. Language falls back to `en`.

## TypeScript

`tsconfig.json`: target `ES2020`, `module` `ESNext`, `moduleResolution` `bundler`, `jsx`
`react-jsx`, `strict`, `noEmit`, `types` `["node"]`, path `@/*`. It includes the app's source and
`vite.config.ts` only, so the server's `.mjs` code is not type-checked. `vite.config.ts` types the
bridge it loads with a type of its own.

## Known gaps

- The dev server listens on every interface by default. The `/bob-api` routes refuse non-local
  callers, but the `/ica-gw` forwarder does not; see
  [bridge, ICA forwarder](../bridge/ica-forwarder.md).

## See Also

- [scripts, toolchain](scripts-and-toolchain.md) -- the scripts that run this config
- [dependencies, versions](dependencies.md) -- the plugin packages
- [bridge, routes](../bridge/overview.md) -- what the `bob-bridge` plugin mounts
- [desktop app](desktop-app.md) -- the same bridge, served with the built page
