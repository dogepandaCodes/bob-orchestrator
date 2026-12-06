import { defineConfig, type HtmlTagDescriptor, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'

import siteConfiguration from './.figma/make/site.json'

/**
 * What mcp/web/api.mjs exports, as the plugin below uses it. It is loaded by
 * `loadBridge`, never imported: an import would bundle it, and the files it
 * pulls in, into this config, and an edit to any of them would restart Vite and
 * reload the page.
 */
type Api = {
  handle(req: IncomingMessage, res: ServerResponse): boolean
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean
  retire(): void
  shutdown(): Promise<void>
}
type Bridge = {
  createApi(options: { cwd: string; log(line: string): void; dev: { stale(): boolean; restart(): void } }): Api
}

// A path held in a variable, so the config bundler cannot resolve it.
const BRIDGE_PATH = path.resolve(__dirname, 'mcp', 'web', 'api.mjs')
// Node keeps a module by its URL for the life of the process, and a restart of Vite stays in this process.
// Each config load therefore names the bridge by a fresh tag, and the hook below passes the tag on to
// the files the bridge imports, so a restart loads the code as it is now.
const BRIDGE_TAG = Date.now()
const BRIDGE_HOOKS = String.raw`
export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context)
  const tag = /[?&](orch=\d+)/.exec(context.parentURL ?? '')
  if (!tag || !resolved.url.startsWith('file:') || resolved.url.includes('?') || resolved.url.includes('/node_modules/')) return resolved
  return { ...resolved, url: resolved.url + '?' + tag[1] }
}
`

let bridgePromise: Promise<Bridge> | undefined
const loadBridge = (): Promise<Bridge> => {
  if (!bridgePromise) {
    const hooks = globalThis as unknown as { __orchestratorBridgeHooks?: boolean }
    if (!hooks.__orchestratorBridgeHooks) {
      hooks.__orchestratorBridgeHooks = true
      try {
        register(`data:text/javascript,${encodeURIComponent(BRIDGE_HOOKS)}`)
      } catch {
        // Without the hook only the bridge file itself is fresh after a restart.
      }
    }
    bridgePromise = (import(`${pathToFileURL(BRIDGE_PATH).href}?orch=${BRIDGE_TAG}`) as Promise<Bridge>).catch((e) => {
      bridgePromise = undefined
      throw e
    })
  }
  return bridgePromise
}

// The files the bridge (mcp/web/api.mjs) pulls in. The running bridge holds their code from when it was loaded.
const BRIDGE_FILES = new Set(
  [
    'web/api.mjs', 'node.mjs', 'term/bridge.mjs', 'term/clis.mjs', 'term/client.mjs', 'playbook.mjs', 'devsessions.mjs', 'term/modelInfo.mjs',
    'remote/connection.mjs', 'remote/proxy.mjs', 'remote/sshconfig.mjs', 'remote/bundle.mjs', 'remote/tar.mjs', 'approvals.mjs',
  ].map((f) =>
    path.resolve(__dirname, 'mcp', f),
  ),
)

// Vite config — https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // .figma/make/deploy-preview passes `--mode development` for cached-preview builds.
  const emitSourcemaps = mode === 'development'

  return {
    base: process.env.FIGMA_PUBLIC_URL ? `${process.env.FIGMA_PUBLIC_URL}/` : '/',
    build: {
      sourcemap: emitSourcemaps ? 'inline' : false,
      minify: !emitSourcemaps,
    },
    plugins: [
      react(),
      tailwindcss(),
      figmaSiteConfiguration(siteConfiguration),
      figmaErrorOverlayReplay(),
      figmaReactRefreshBoundaryFallback(),
      figmaMakeKitPlugin({ storiesGlob: '/src/**/*.stories.{ts,tsx,js,jsx}' }),
      bobBridge(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      host: process.env.FIGMA_DEV_SERVER_HOST || '0.0.0.0',
      port: parseInt(process.env.PORT || '8443'),
      strictPort: true,
      watch: {
        ignored: [
          '**/.figma/**',
          // The page never imports docs/; the knowledge graph is read by the MCP server.
          '**/docs/**',
          // Build output: the built page and the desktop app's installers. Building them reloaded the page.
          '**/dist/**',
          '**/release/**',
          // The download site is a separate static page, deployed on its own.
          '**/site/**',
        ],
      },
    },
    preview: {
      host: process.env.FIGMA_DEV_SERVER_HOST || '0.0.0.0',
      port: parseInt(process.env.PORT || '8443'),
    },
  }
})

type FigmaSiteConfiguration = {
  title?: string
  description?: string
  language?: string
  robots?: {
    index?: boolean
  }
  icons?: {
    icon?: string
  }
  openGraph?: {
    image?: string
  }
  analytics?: {
    googleAnalyticsId?: string
  }
  customScripts?: {
    headStart?: string
    headEnd?: string
    bodyStart?: string
    bodyEnd?: string
  }
  accessibility?: {
    addBypassLinks?: boolean
  }
}

/** Applies /.figma/make/site.json to the generated document shell. */
function figmaSiteConfiguration(config: FigmaSiteConfiguration): Plugin {
  function sanitizeHtmlValue(value: string | undefined): string {
    return value?.replace(/[^a-zA-Z0-9_-]/g, '') || ''
  }
  function escapeHtmlText(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  function replaceHtmlCommentSlot(html: string, slotName: string, content: string): string {
    return html.replace(`<!-- ${slotName} -->`, content)
  }

  const title = config.title ?? "Figma Make App"
  const description = config.description ?? ''
  const favicon = config.icons?.icon ?? ''
  const socialImage = config.openGraph?.image ?? ''
  const language = sanitizeHtmlValue(config.language) || 'en'
  const googleAnalyticsId = sanitizeHtmlValue(config.analytics?.googleAnalyticsId)
  const headStart = config.customScripts?.headStart ?? ''
  const headEnd = config.customScripts?.headEnd ?? ''
  const bodyStart = config.customScripts?.bodyStart ?? ''
  const bodyEnd = config.customScripts?.bodyEnd ?? ''
  const robotsTxt = config.robots?.index === false ? 'User-agent: *\nDisallow: /\n' : ''

  return {
    name: 'figma-site-configuration',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!robotsTxt || req.url?.split('?')[0] !== '/robots.txt') return next()

        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(robotsTxt)
      })
    },
    generateBundle() {
      if (!robotsTxt) return

      this.emitFile({
        type: 'asset',
        fileName: 'robots.txt',
        source: robotsTxt,
      })
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        let result = html
        result = replaceHtmlCommentSlot(result, 'figma:lang', language)
        result = replaceHtmlCommentSlot(result, 'figma:title', escapeHtmlText(title))
        result = replaceHtmlCommentSlot(result, 'figma:head-start', headStart)
        result = replaceHtmlCommentSlot(result, 'figma:head-end', headEnd)
        result = replaceHtmlCommentSlot(result, 'figma:body-start', bodyStart)
        result = replaceHtmlCommentSlot(result, 'figma:body-end', bodyEnd)

        const tags: HtmlTagDescriptor[] = []
        if (description) {
          tags.push({ tag: 'meta', attrs: { name: 'description', content: description }, injectTo: 'head' })
        }
        if (config.robots?.index === false) {
          tags.push({ tag: 'meta', attrs: { name: 'robots', content: 'noindex, nofollow' }, injectTo: 'head' })
        }
        if (favicon) {
          tags.push({ tag: 'link', attrs: { rel: 'icon', href: favicon }, injectTo: 'head' })
        }
        if (title) {
          tags.push({ tag: 'meta', attrs: { property: 'og:title', content: title }, injectTo: 'head' })
        }
        if (description) {
          tags.push({ tag: 'meta', attrs: { property: 'og:description', content: description }, injectTo: 'head' })
        }
        if (socialImage) {
          tags.push(
            { tag: 'meta', attrs: { property: 'og:image', content: socialImage }, injectTo: 'head' },
            { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' }, injectTo: 'head' },
            { tag: 'meta', attrs: { name: 'twitter:image', content: socialImage }, injectTo: 'head' },
          )
        }

        if (googleAnalyticsId) {
          tags.push(
            {
              tag: 'script',
              attrs: {
                async: true,
                src: `https://www.googletagmanager.com/gtag/js?id=${googleAnalyticsId}`,
              },
              injectTo: 'head',
            },
            {
              tag: 'script',
              children: `
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', ${JSON.stringify(googleAnalyticsId)});
`,
              injectTo: 'head',
            },
          )
        }

        if (config.accessibility?.addBypassLinks) {
          tags.push(
            {
              tag: 'style',
              children: `
  .figma-bypass-link {
    position: fixed;
    top: 8px;
    left: 8px;
    z-index: 2147483647;
    transform: translateY(-150%);
    border-radius: 6px;
    background: #111827;
    color: #fff;
    padding: 8px 12px;
    font: 600 14px/1.2 system-ui, sans-serif;
    text-decoration: none;
  }
  .figma-bypass-link:focus {
    transform: translateY(0);
  }
`,
              injectTo: 'head',
            },
            {
              tag: 'a',
              attrs: { class: 'figma-bypass-link', href: '#root' },
              children: 'Skip to content',
              injectTo: 'body-prepend',
            },
          )
        }

        return {
          html: result,
          tags,
        }
      },
    },
  }
}

/**
 * Replay the most recent build error to clients that connect after
 * it was first broadcast. Vite buffers an error payload only while
 * no clients are connected and clears the buffer on the first
 * reconnect (see `bufferedMessage` in `createWebSocketServer`), so
 * if the preview iframe reloads after Vite already delivered an
 * error to a live socket, the new socket misses the payload and
 * the overlay stays hidden even though the build is still broken.
 * We intercept `ws.send` to remember the latest error and replay
 * it on every new connection; the cache clears on a successful
 * `update` or `full-reload` so a stale overlay can't survive a
 * fixed build.
 */
function figmaErrorOverlayReplay(): Plugin {
  return {
    name: 'figma-error-overlay-replay',
    apply: 'serve',
    configureServer(server) {
      let lastError: object | null = null

      const origSend = server.ws.send.bind(server.ws) as (...args: any[]) => void
      server.ws.send = ((...args: any[]) => {
        const payload = args[0]
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const type = (payload as { type?: string }).type
          if (type === 'error') {
            lastError = payload as object
          } else if (type === 'update' || type === 'full-reload') {
            lastError = null
          }
        }
        return origSend(...args)
      }) as typeof server.ws.send

      server.ws.on('connection', (socket) => {
        if (lastError !== null) {
          socket.send(JSON.stringify(lastError))
        }
      })
    },
  }
}

/**
 * Reload when a module that previously defined a React Refresh boundary stops
 * defining one. This happens when an agent moves a component into a new file
 * and replaces the old module with a re-export:
 *
 *   export { default } from './app/App'
 *
 * Vite otherwise accepts the update using the previous module's HMR boundary,
 * but the re-export-only transform no longer registers a replacement for the
 * mounted component family. React reports a successful refresh while leaving
 * the old tree mounted until the page is reloaded.
 */
function figmaReactRefreshBoundaryFallback(): Plugin {
  const hadRefreshBoundary = new Map<string, boolean>()
  let sendFullReload: (() => void) | null = null

  return {
    name: 'figma-react-refresh-boundary-fallback',
    apply: 'serve',
    enforce: 'post',
    configureServer(server) {
      sendFullReload = () => server.ws.send({ type: 'full-reload', path: '*' })
    },
    transform(code, id) {
      if (!/\.[jt]sx?(?:\?|$)/.test(id) || id.includes('/node_modules/')) return null

      const moduleId = id.split('?')[0] ?? id
      const hasRefreshBoundary = code.includes('registerExportsForReactRefresh')
      const previousHadRefreshBoundary = hadRefreshBoundary.get(moduleId)
      hadRefreshBoundary.set(moduleId, hasRefreshBoundary)

      if (previousHadRefreshBoundary && !hasRefreshBoundary) {
        queueMicrotask(() => sendFullReload?.())
      }

      return null
    },
  }
}

/**
 * Serves a blank render-target page at /.figma/make/kit.html that
 * the Figma preview script drives directly. The page exposes a
 * registry of every file matching `storiesGlob` on
 * window.__FIGMA__.stories so the design surface can dynamically
 * import + mount each entry into its own grid view.
 *
 * Dev-only: `apply: 'serve'` gates the plugin to `vite dev`. Prod
 * builds (`vite build`) skip it entirely so the route doesn't leak
 * into shipped bundles.
 */
function figmaMakeKitPlugin(options: { storiesGlob: string | string[] }): Plugin {
  const storiesGlob = Array.isArray(options.storiesGlob) ? options.storiesGlob : [options.storiesGlob]
  const ROUTE = '/.figma/make/kit.html'
  const VIRTUAL_ID = 'virtual:figma-stories'
  const RESOLVED_ID = '\0' + VIRTUAL_ID
  const STORIES_MODULE = `export const stories = import.meta.glob(${JSON.stringify(storiesGlob)})`
  const HTML_BOOTSTRAP = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body>
<div id="figma-make-kit-root"></div>
<script type="module">
  import { stories } from 'virtual:figma-stories'
  window.__FIGMA__ = Object.assign(window.__FIGMA__ ?? {}, { stories })
  window.dispatchEvent(new CustomEvent('figma.ready'))
</script>
</body>
</html>`

  return {
    name: 'figma-make-kit',
    apply: 'serve',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID
      return null
    },
    load(id) {
      if (id !== RESOLVED_ID) return null
      return STORIES_MODULE
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || ''
        if (url.split('?')[0] !== ROUTE) return next()

        try {
          res.setHeader('Content-Type', 'text/html')
          res.end(await server.transformIndexHtml(url, HTML_BOOTSTRAP))
        } catch (err) {
          next(err as Error)
        }
      })
    },
  }
}

/**
 * The bridge from the page to this machine (mcp/web/api.mjs): the `/bob-api`
 * routes, dev mode's terminal WebSocket and the `/ica-gw` forwarder. The app's
 * own server (mcp/web/serve.mjs) mounts the same module for the built page;
 * the dev server adds what only it has: a running MCP server retired when its
 * code changes, and a notice when the bridge's own code did.
 */
function bobBridge(): Plugin {
  return {
    name: 'bob-bridge',
    apply: 'serve',
    configureServer(server) {
      // The bridge's code changed after it was loaded: the page offers a restart.
      let bridgeStale = false
      let api: Promise<Api> | undefined
      const getApi = () =>
        (api ??= loadBridge()
          .then((bridge) =>
            bridge.createApi({
              cwd: __dirname,
              log: (line) => server.config.logger.info(line, { timestamp: true }),
              dev: {
                stale: () => bridgeStale,
                restart: () => void server.restart().catch((e: Error) => server.config.logger.error(`[bob] restart failed: ${e.message}`)),
              },
            }),
          )
          .catch((e) => {
            api = undefined
            throw e
          }))

      // Closing (a restart, or stopping the dev server) also ends a remote connection: its ssh processes are this server's.
      server.httpServer?.on('close', () => void api?.then((a) => a.shutdown()))
      server.httpServer?.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        // Vite's own hot-reload socket shares this server: leave every other path to it.
        if ((req.url ?? '').split('?')[0] !== '/bob-api/term') return
        getApi()
          .then((a) => a.upgrade(req, socket, head))
          .catch(() => socket.destroy())
      })
      // The page never imports mcp/, so HMR won't notice an edit there — retire
      // the running copy instead, and the next request starts the new code.
      // The bridge is code in this process, so it cannot be swapped: tell the
      // page, which offers a restart, rather than restarting Vite and reloading it.
      const mcpDir = path.resolve(__dirname, 'mcp') + path.sep
      server.watcher.on('change', (file) => {
        if (file.startsWith(mcpDir) && file.endsWith('.mjs')) void api?.then((a) => a.retire())
        if (api && !bridgeStale && BRIDGE_FILES.has(file)) {
          bridgeStale = true
          server.ws.send({ type: 'custom', event: 'orchestrator:bridge-stale' })
        }
      })

      server.middlewares.use((req, res, next) => {
        if (!/^\/(bob-api|ica-gw)(\/|\?|$)/.test(req.url ?? '')) return next()
        getApi().then(
          (a) => {
            if (!a.handle(req, res)) next()
          },
          (e: Error) => {
            res.statusCode = 502
            res.setHeader('content-type', 'application/json')
            res.end(JSON.stringify({ error: `The bridge did not load: ${e.message}` }))
          },
        )
      })
    },
  }
}
