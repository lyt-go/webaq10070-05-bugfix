import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin, type HtmlTagDescriptor } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
// 启动恢复守卫会被内联进每个 HTML 入口，文件不参与构建，保证拿到旧 HTML 时也能执行。
const bootRecoverySource = readFileSync(fileURLToPath(new URL('./scripts/boot-recovery.js', import.meta.url)), 'utf8')
const appVersion = process.env.APP_VERSION || 'dev'

// 发布切换时旧版产物会被下架：入口脚本使用固定文件名，避免旧 HTML 按旧哈希请求 404；
// 同时注入内联守卫，混装窗口里残余的旧哈希请求失败后自动从原地址刷新一次。
function releaseRecoveryPlugin(): Plugin {
  return {
    name: 'build-trace-desk:release-recovery',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler(html: string) {
        const tags: HtmlTagDescriptor[] = [
          { tag: 'script', injectTo: 'head-prepend', children: bootRecoverySource },
          { tag: 'meta', injectTo: 'head-prepend', attrs: { name: 'app-version', content: appVersion } },
        ]
        return { html, tags }
      },
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: appVersion, buildTime: new Date().toISOString() }, null, 2),
      })
    },
  }
}

export default defineConfig({
  plugins: [vue(), releaseRecoveryPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    // 入口产物固定文件名（不带内容哈希），旧版 HTML 刷新后请求的就是当前版本的入口；
    // 按需代码块与 CSS 仍保留内容哈希，便于长缓存。
    rollupOptions: {
      input: { app: 'index.html', desk: 'desk.html' },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'assets/chunk-[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          const name = assetInfo.name ?? ''
          if (name.endsWith('.css')) return 'assets/[name]-[hash][extname]'
          return 'assets/[name]-[hash][extname]'
        },
      },
    },
    // 不再注入 modulepreload 哈希 polyfill：它本身是旧版 HTML 的第二个 404 请求来源，
    // 现代浏览器原生支持 modulepreload，关闭后发布切换少一条会失效的请求。
    modulePreload: { polyfill: false },
    sourcemap: process.env.INTERNAL_DEBUG === '1' ? 'hidden' : false,
  },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
})
