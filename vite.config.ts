import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import type { Plugin, PluginOption, ProxyOptions, UserConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

function loadClientEnv(mode: string) {
  return loadEnv(mode, process.cwd(), '')
}

function resolveAllowedHosts(env: Record<string, string>) {
  return env.VITE_ALLOWED_HOSTS
    ? env.VITE_ALLOWED_HOSTS.split(',').map((host) => host.trim()).filter(Boolean)
    : []
}

function resolveDisablePwa(env: Record<string, string>) {
  return env.VITE_DISABLE_PWA === '1' || env.VITE_DISABLE_PWA === 'true'
}

function disabledPwaRegisterPlugin(): Plugin {
  const moduleId = 'virtual:pwa-register'
  const resolvedModuleId = `\0${moduleId}`
  return {
    name: 'pneumata-disabled-pwa-register',
    resolveId(id) {
      return id === moduleId ? resolvedModuleId : null
    },
    load(id) {
      if (id !== resolvedModuleId) return null
      return 'export function registerSW() { return () => undefined }'
    },
  }
}

function manualDevUpdatePlugin(): Plugin {
  let updateVersion = Date.now()

  const notifyClients = () => {
    updateVersion = Date.now()
  }

  return {
    name: 'pneumata-manual-dev-update',
    apply: 'serve',
    // A second dev server can replace optimized chunks while the first still
    // serves its old module graph, loading two copies of React on lazy routes.
    config(config, env) {
      if (config.cacheDir || env.mode === 'test' || env.isPreview) return
      const port = config.server?.port
      const scope = config.server?.middlewareMode || !port ? 'process-' + process.pid : 'port-' + port
      return { cacheDir: 'node_modules/.vite/' + scope }
    },
    configureServer(server) {
      server.middlewares.use('/__pneumata_dev_updates', (request, response, next) => {
        if (request.method !== 'GET') {
          next()
          return
        }
        const payload = JSON.stringify({ version: updateVersion })
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store, max-age=0',
          'Content-Length': Buffer.byteLength(payload),
        })
        response.end(payload)
      })

      server.watcher.on('change', notifyClients)
      server.watcher.on('add', notifyClients)
      server.watcher.on('unlink', notifyClients)
    },
  }
}

function devServiceWorkerCleanupPlugin(): Plugin {
  const cleanupServiceWorker = [
    'self.addEventListener("install", event => { self.skipWaiting(); });',
    'self.addEventListener("activate", event => {',
    '  event.waitUntil((async () => {',
    '    const keys = await caches.keys();',
    '    await Promise.all(keys.map(key => caches.delete(key)));',
    '    await self.registration.unregister();',
    '  })());',
    '});',
    '',
  ].join('\n')

  return {
    name: 'pneumata-dev-service-worker-cleanup',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url?.split('?')[0]
        if (url !== '/sw.js') {
          next()
          return
        }

        response.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          'Service-Worker-Allowed': '/',
          'Content-Length': Buffer.byteLength(cleanupServiceWorker),
        })
        response.end(cleanupServiceWorker)
      })
    },
  }
}

function isPublicAiProxyPath(pathname: string) {
  return pathname === '/ai'
    || pathname.startsWith('/ai/')
    || pathname === '/v1'
    || pathname.startsWith('/v1/')
    || pathname === '/models'
    || pathname.startsWith('/models/')
    || pathname === '/chat/completions'
    || pathname.startsWith('/chat/completions/')
    || pathname === '/responses'
    || pathname.startsWith('/responses/')
    || pathname === '/embeddings'
    || pathname.startsWith('/embeddings/')
    || pathname === '/images/generations'
    || pathname.startsWith('/images/generations/')
    || pathname === '/anthropic'
    || pathname.startsWith('/anthropic/')
    || pathname === '/web_search'
    || pathname.startsWith('/web_search/')
    || /^\/setup-[^/]+\.(?:sh|ps1)$/.test(pathname)
}

function publicAiProxyCorsPlugin(): Plugin {
  return {
    name: 'pneumata-public-ai-proxy-cors',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const origin = request.headers.origin
        const pathname = request.url ? new URL(request.url, 'http://localhost').pathname : ''
        if (!origin || !isPublicAiProxyPath(pathname)) {
          next()
          return
        }

        response.setHeader('Access-Control-Allow-Origin', origin)
        response.setHeader('Vary', 'Origin, Access-Control-Request-Headers')
        response.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
        response.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-api-key,anthropic-version,anthropic-beta,openai-beta')
        if (request.method === 'OPTIONS') {
          response.statusCode = 204
          response.end()
          return
        }
        next()
      })
    },
  }
}

function setForwardedHeaders(proxyRequest: { setHeader(name: string, value: string): void }, request: { headers: Record<string, string | string[] | undefined> }) {
  const hostHeader = request.headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!host) return;

  const forwardedProtoHeader = request.headers['x-forwarded-proto'];
  const forwardedProto = Array.isArray(forwardedProtoHeader) ? forwardedProtoHeader[0] : forwardedProtoHeader;
  const proto = forwardedProto || 'http';

  proxyRequest.setHeader('x-forwarded-host', host);
  proxyRequest.setHeader('x-forwarded-proto', proto);
  const portMatch = host.match(/:(\d+)$/);
  if (portMatch?.[1]) proxyRequest.setHeader('x-forwarded-port', portMatch[1]);
}

export default defineConfig(({ mode }) => {
  const env = loadClientEnv(mode)
  const allowedHosts = resolveAllowedHosts(env)
  const appBase = env.VITE_APP_BASE || '/'
  const disablePwa = resolveDisablePwa(env)
  const proxy: Record<string, string | ProxyOptions> = {
    '/api': {
      target: 'http://localhost:5170',
      changeOrigin: true,
      ws: true,
      configure(proxy) {
        proxy.on('proxyReq', (proxyRequest, request) => {
          setForwardedHeaders(proxyRequest, request)
        })
        proxy.on('proxyRes', (proxyRes) => {
          proxyRes.headers['x-pneumata-vite-proxy'] = 'Pneumata-Client:5173';
        })
      },
    },
    '/uploads': {
      target: 'http://localhost:5170',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('proxyReq', (proxyRequest, request) => {
          setForwardedHeaders(proxyRequest, request)
        })
      },
    },
    '^/ai(?:/|$)': {
      target: 'http://localhost:5170',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('proxyReq', (proxyRequest, request) => {
          setForwardedHeaders(proxyRequest, request)
        })
      },
    },
    '^/v1(?:/|$)': {
      target: 'http://localhost:5170',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('proxyReq', (proxyRequest, request) => {
          setForwardedHeaders(proxyRequest, request)
        })
      },
    },
    '^/(models|responses|embeddings|chat/completions|images/generations|anthropic|web_search)(?:/|$)': {
      target: 'http://localhost:5170',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('proxyReq', (proxyRequest, request) => {
          setForwardedHeaders(proxyRequest, request)
        })
      },
    },
    '^/setup-[^/]+\\.(sh|ps1)$': {
      target: 'http://localhost:5170',
      changeOrigin: true,
      configure(proxy) {
        proxy.on('proxyReq', (proxyRequest, request) => {
          setForwardedHeaders(proxyRequest, request)
        })
      },
    },
  }

  return {
    base: appBase,
    // The local composition worker is lazy-loaded. Keep its ESM entry out of
    // Vite's optimizer so an old dependency hash cannot block the first load.
    optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', 'call-audio-lib'] },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      cors: false,
      // Runtime settings control updates through DevUpdatePrompt.
      hmr: false,
      allowedHosts,
      proxy,
    },
    plugins: [
      publicAiProxyCorsPlugin(),
      react(),
      manualDevUpdatePlugin(),
      devServiceWorkerCleanupPlugin(),
      ...(disablePwa ? [disabledPwaRegisterPlugin()] : []),
      ...(disablePwa ? [] : [VitePWA({
        registerType: 'prompt',
        includeAssets: ['favicon.svg', 'logo-192.png', 'logo-512.png'],
        manifest: {
          name: 'Sense Murmur',
          short_name: 'SenseMurmur',
          description: 'AI Multi-Agent Social World Simulation Platform',
          theme_color: '#6750A4',
          background_color: '#FEF7FF',
          display: 'standalone',
          scope: '/',
          start_url: '/',
          icons: [
            {
              src: 'logo-192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'logo-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          clientsClaim: false,
          skipWaiting: false,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          globIgnores: ['**/icon-lucide-*.js', '**/icon-phosphor-*.js', '**/ReplyBoard-*.js', '**/ffmpeg-core*', '**/typescript-*.js', '**/AvatarCallPage-*.js', '**/AgoraRTC_N-production-*.js', '**/avatarCallAudio-*.js', '**/avatarCallScene-*.js', '**/avatarCallSituation-*.js', '**/Live2DCharacterPortrait-*.js', '**/vendor-live2d-*.js', '**/cubism4.es-*.js'],
          // Route navigations explicitly so a reload can bypass the cached shell.
          directoryIndex: null,
          navigateFallback: null,
          runtimeCaching: [
            {
              urlPattern: ({ request, url }) => request.mode === 'navigate' && (
                request.cache === 'reload' || request.cache === 'no-cache' || url.searchParams.has('__app_reload')
              ),
              handler: 'NetworkOnly',
              options: { precacheFallback: { fallbackURL: 'index.html' } },
            },
            {
              // Reuse the revisioned precache entry, never cache a separate HTML copy per chat.
              urlPattern: ({ request }) => request.mode === 'navigate',
              handler: 'CacheOnly',
              options: { precacheFallback: { fallbackURL: 'index.html' } },
            },
            {
              urlPattern: /\/assets\/icon-(lucide|phosphor)-[^/]+\.js$/,
              handler: 'CacheFirst',
              options: { cacheName: 'app-icon-packs', expiration: { maxEntries: 4 } },
            },
            {
              urlPattern: /\/assets\/ReplyBoard-[^/]+\.js$/,
              handler: 'CacheFirst',
              options: { cacheName: 'reply-board', expiration: { maxEntries: 2 } },
            },
            {
              urlPattern: /\/assets\/ffmpeg-core-[^/]+\.(?:js|wasm)$/,
              handler: 'CacheFirst',
              options: {
                cacheName: 'local-media-composition-engine',
                expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 90 },
                cacheableResponse: { statuses: [200] },
              },
            },
            {
              urlPattern: /\/uploads\/avatars\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'avatar-images',
                expiration: {
                  maxEntries: 400,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/api\.openai\.com\/.*/i,
              handler: 'NetworkOnly',
            },
          ],
        },
      }) as unknown as PluginOption]),
    ],
    resolve: {
      alias: {
        'call-audio-lib': dirname(createRequire(import.meta.url).resolve('@mediapipe/tasks-audio')),
        '@': '/src',
      },
    },
    build: {
      rollupOptions: {
        output: {
          // The audio worker imports this asset as a module. Some hosts serve .mjs as binary.
          assetFileNames: asset => asset.names.includes('audio_bundle.mjs')
            ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]',
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('/@pixi/') || id.includes('/pixi.js/')) return 'vendor-live2d'
              if (id.includes('@mui/x-charts')) return 'vendor-mui-charts'
              if (id.includes('@emotion/')) return 'vendor-emotion'
              if (id.includes('@mui/')) return 'vendor-mui-core'
              if (id.includes('react-router') || id.includes('@remix-run/')) return 'vendor-router'
              if (id.includes('react-i18next') || id.includes('i18next')) return 'vendor-i18n'
              if (id.includes('react/jsx-runtime') || id.includes('/react/') || id.includes('/react-dom/')) return 'vendor-react'
            }
          },
        },
      },
    },
  } as UserConfig
})
