/*
 * 静态发布服务器测试：用两份自建 fixture 发布验证
 *  1. 深链 /lock 刷新回退 index.html（SPA fallback）；
 *  2. 固定入口 no-cache、哈希资源 immutable、404 不穿越；
 *  3. 切换 current 符号链接后无需重启即可服务新版本（无混装）；
 *  4. 旧发布目录删除后旧哈希请求返回 404，而固定入口 app.js 始终可用。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { request as rawRequest } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const serveScript = join(here, '..', 'serve-release.mjs')

function makeRelease(base, name, versionTag) {
  const dir = join(base, 'releases', name)
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'index.html'),
    `<!doctype html><html><head><script src="/app.js"></script></head><body data-version="${versionTag}"></body></html>`)
  writeFileSync(join(dir, 'desk.html'), '<html><body>desk</body></html>')
  writeFileSync(join(dir, 'app.js'), `window.__RELEASE__="${versionTag}"`)
  writeFileSync(join(dir, 'version.json'), JSON.stringify({ version: versionTag }))
  writeFileSync(join(dir, 'assets', `chunk-${versionTag}.js`), `// ${versionTag}`)
  return dir
}

function waitForStartup(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('测试服务器启动超时')), 5000)
    child.stdout.on('data', (chunk) => {
      const text = String(chunk)
      const match = text.match(/http:\/\/[^:]+:(\d+)/)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
    child.on('exit', (code) => reject(new Error(`测试服务器提前退出，code=${code}`)))
  })
}

export async function runServerTests() {
  const workDir = mkdtempSync(join(tmpdir(), 'serve-test-'))
  const v1 = makeRelease(workDir, '20260101000000', 'v1')
  const v2 = makeRelease(workDir, '20260102000000', 'v2')
  const currentLink = join(workDir, 'releases', 'current')
  symlinkSync(v1, currentLink, 'dir')

  // 端口 0 让操作系统分配空闲端口，避免与残留进程冲突。
  const child = spawn(process.execPath, [serveScript, currentLink], {
    cwd: workDir,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  const port = await waitForStartup(child)

  async function request(pathname) {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`)
    return {
      status: response.status,
      cacheControl: response.headers.get('cache-control'),
      contentType: response.headers.get('content-type'),
      body: await response.text(),
    }
  }

  function rawStatus(pathname) {
    // fetch/URL 会规范化 /../，这里用裸 HTTP 请求把穿越路径原样发出去。
    return new Promise((resolve, reject) => {
      const req = rawRequest({ host: '127.0.0.1', port, path: pathname }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      })
      req.on('error', reject)
      req.end()
    })
  }

  try {
    // 1. 首页与深链 SPA 回退
    const home = await request('/')
    assert.equal(home.status, 200)
    assert.match(home.body, /data-version="v1"/)
    assert.match(home.cacheControl, /no-cache/, 'HTML 入口不得被强缓存')

    const deepLink = await request('/lock')
    assert.equal(deepLink.status, 200, '/lock 深链刷新应回退 index.html 而不是 404')
    assert.match(deepLink.body, /app\.js/, '回退内容为当前发布的入口 HTML')

    // 2. 缓存策略
    const entry = await request('/app.js')
    assert.equal(entry.status, 200)
    assert.match(entry.cacheControl, /no-cache/, '固定入口 app.js 必须不缓存')
    const hashAsset = await request('/assets/chunk-v1.js')
    assert.equal(hashAsset.status, 200)
    assert.match(hashAsset.cacheControl, /immutable/, '哈希资源应长缓存')
    const versionJson = await request('/version.json')
    assert.match(versionJson.cacheControl, /no-cache/)

    // 3. 路径穿越与真实 404
    const traversal = await rawStatus('/../package.json')
    assert.notEqual(traversal, 200, '目录穿越不得读到发布目录外文件')
    const missing = await request('/assets/gone.js')
    assert.equal(missing.status, 404)

    // 4. 原子切换到 v2：同一进程立刻只服务新版本
    rmSync(currentLink)
    symlinkSync(v2, currentLink, 'dir')
    const homeV2 = await request('/')
    assert.match(homeV2.body, /data-version="v2"/, '切换 current 后应立即服务新版本')
    const entryV2 = await request('/app.js')
    assert.match(entryV2.body, /v2/, '固定入口文件名不变，旧书签刷新拿到的是新脚本')

    // 5. 旧发布下架：旧哈希 404，固定入口仍 200 —— 这正是旧书签恢复路径
    rmSync(v1, { recursive: true, force: true })
    assert.equal(existsSync(v1), false)
    const oldHashed = await request('/assets/chunk-v1.js')
    assert.equal(oldHashed.status, 404, '旧发布脚本已下架')
    const stableEntry = await request('/app.js')
    assert.equal(stableEntry.status, 200, '固定入口不受旧发布下架影响，刷新即可恢复')

    console.log('  [ok] 发布服务器：SPA回退 / 缓存策略 / 原子切换无混装 / 旧脚本下架后固定入口可用')
  } finally {
    child.kill('SIGTERM')
    rmSync(workDir, { recursive: true, force: true })
  }
}
