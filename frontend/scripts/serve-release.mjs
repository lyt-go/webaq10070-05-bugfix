#!/usr/bin/env node
/*
 * 生产静态服务器（零外部依赖，仅用 Node 内置模块）。
 *
 * 关键点：
 *  - 默认服务 releases/current 指向的当前发布目录，发布切换后新请求一律落到新版本，
 *    不会出现两个不同发布版本混装；每次请求重新解析符号链接，切换无需重启进程。
 *  - 固定入口（index.html / app.js / desk.js / version.json）不缓存，保证刷新即新版；
 *    带内容哈希的 assets/ 长缓存不可变，正常构建产物不会因恢复逻辑产生重复请求。
 *  - 前端是 history 路由，/lock 这类深链刷新时回退到 index.html，而不是 404 白屏。
 *  - 任何文件不存在都返回 404，绝不回退到目录之外的路径（防穿越）。
 */
import { createServer } from 'node:http'
import { createReadStream, existsSync } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { join, normalize, resolve, sep, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(root, '..')
const requestedRoot = process.argv[2] || process.env.WEB_ROOT || join(projectRoot, 'releases', 'current')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

const ALWAYS_FRESH = /(^|\/)(index|desk)\.html$|(^|\/)(app|desk)\.js$|(^|\/)version\.json$/

function cacheHeaderFor(pathname) {
  if (ALWAYS_FRESH.test(pathname)) {
    return 'no-cache, no-store, must-revalidate'
  }
  if (pathname.startsWith('/assets/')) {
    return 'public, max-age=31536000, immutable'
  }
  return 'no-cache'
}

async function resolveWebRoot() {
  try {
    return await realpath(requestedRoot)
  } catch {
    return resolve(requestedRoot)
  }
}

async function findFile(webRoot, pathname) {
  const safePath = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '')
  const candidate = join(webRoot, safePath)
  if (candidate !== webRoot && !candidate.startsWith(webRoot + sep)) return null
  try {
    const info = await stat(candidate)
    if (info.isFile()) return candidate
  } catch {
    /* 落到 SPA 回退逻辑 */
  }
  // 带文件扩展名的请求（脚本/样式/哈希资产等）缺失时必须给真实 404，
  // 启动恢复守卫正是靠这个失败信号触发一次自动刷新；返回 HTML 反而会造成 MIME 混乱。
  if (safePath.includes('.') && !safePath.endsWith('/')) return null
  // history 路由深链（如 /lock）与目录请求统一回退到当前发布的 index.html。
  const fallback = join(webRoot, 'index.html')
  return existsSync(fallback) ? fallback : null
}

const server = createServer(async (req, res) => {
  const webRoot = await resolveWebRoot()
  const url = new URL(req.url ?? '/', 'http://localhost')
  const file = await findFile(webRoot, url.pathname)
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('404 Not Found')
    return
  }
  const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': cacheHeaderFor(url.pathname),
    'x-content-type-options': 'nosniff',
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, headers)
    res.end()
    return
  }
  res.writeHead(200, headers)
  createReadStream(file).on('error', () => {
    res.destroy()
  }).pipe(res)
})

const requestedPort = Number(process.env.PORT || 5173)
const host = process.env.HOST || '0.0.0.0'

server.listen(requestedPort, host, async () => {
  const actualPort = server.address()?.port ?? requestedPort
  const webRoot = await resolveWebRoot()
  let releaseCount = 0
  try {
    releaseCount = (await readdir(join(projectRoot, 'releases'), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory()).length
  } catch {
    /* releases 目录尚未创建时忽略 */
  }
  console.log(`[serve-release] 静态服务已启动: http://${host}:${actualPort}`)
  console.log(`[serve-release] 当前发布目录: ${webRoot}`)
  console.log(`[serve-release] 历史发布保留: ${releaseCount} 个（旧脚本随旧发布目录整体下架）`)
})
