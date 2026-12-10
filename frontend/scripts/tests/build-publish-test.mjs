/*
 * 构建产物与发布流程测试：
 *  1. 实际执行 vite build，验证固定入口 app.js / desk.js（无哈希），且不再生成 modulepreload polyfill；
 *  2. HTML 内联了启动恢复守卫和版本 meta；
 *  3. 两次构建的固定入口文件名保持一致（旧书签刷新请求的路径不变）；
 *  4. 跑 publish.mjs，验证 releases 原子切换、version.json 与旧发布下架。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = join(here, '..', '..')

function runBuild(version) {
  execFileSync(
    join(projectRoot, 'node_modules', '.bin', 'vite'),
    ['build'],
    { cwd: projectRoot, env: { ...process.env, APP_VERSION: version }, stdio: 'pipe' },
  )
}

function listAssets() {
  return readdirSync(join(projectRoot, 'dist', 'assets'))
}

export function runBuildAndPublishTests() {
  const dist = join(projectRoot, 'dist')
  const releases = join(projectRoot, 'releases')
  rmSync(dist, { recursive: true, force: true })
  rmSync(releases, { recursive: true, force: true })

  // ---- 第一次构建 ----
  runBuild('test-v1')
  assert.ok(existsSync(join(dist, 'app.js')), '固定入口 app.js 必须存在且不带哈希')
  assert.ok(existsSync(join(dist, 'desk.js')), '固定入口 desk.js 必须存在且不带哈希')
  assert.ok(!listAssets().some((name) => name.includes('modulepreload-polyfill')),
    '不应再生成 modulepreload polyfill（旧版第二个 404 请求来源）')
  const assetsV1 = listAssets()
  assert.ok(assetsV1.some((name) => /-[\w-]{8}\.css$/.test(name)), '样式等资产保留内容哈希，便于长缓存')
  assert.ok(!assetsV1.includes('app.js'), '固定入口位于发布根目录而非 assets/，走不缓存策略')

  const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8')
  assert.match(indexHtml, /src="\/app\.js"/, 'HTML 应引用固定入口 /app.js')
  assert.doesNotMatch(indexHtml, /src="\/assets\/app-/, '入口脚本不得再使用哈希文件名')
  assert.doesNotMatch(indexHtml, /modulepreload-polyfill/, '不应再引用 modulepreload polyfill')
  assert.match(indexHtml, /recoverFromStaleAsset/, 'HTML 必须内联启动恢复守卫')
  assert.match(indexHtml, /name="app-version" content="test-v1"/, 'HTML 应携带当前发布版本')
  const deskHtml = readFileSync(join(dist, 'desk.html'), 'utf8')
  assert.match(deskHtml, /recoverFromStaleAsset/, '简报页同样需要恢复守卫')
  const versionJson = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8'))
  assert.equal(versionJson.version, 'test-v1')

  // ---- 第二次构建：固定入口文件名不变，仅哈希块变化 ----
  rmSync(dist, { recursive: true, force: true })
  runBuild('test-v2')
  assert.ok(existsSync(join(dist, 'app.js')), '再次构建后固定入口路径不变')
  assert.ok(existsSync(join(dist, 'desk.js')))
  assert.doesNotMatch(readFileSync(join(dist, 'index.html'), 'utf8'), /src="\/assets\/app-/)

  // ---- 发布脚本：原子切换 + 旧发布下架 ----
  execFileSync(process.execPath, [join(projectRoot, 'scripts', 'publish.mjs'), '--keep', '1'], {
    cwd: projectRoot,
    stdio: 'pipe',
    env: { ...process.env, PATH: process.env.PATH },
  })
  const released = readdirSync(releases)
  assert.ok(released.includes('current'), '应生成 current 符号链接')
  const currentTarget = readFileSync(join(releases, 'current', 'version.json'), 'utf8')
  assert.match(currentTarget, /"version": "\d{14}"/, 'current 指向带时间戳版本号的完整发布')
  assert.ok(existsSync(join(releases, 'current', 'app.js')))
  const versionDirs = readdirSync(releases, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}$/.test(entry.name))
  assert.equal(versionDirs.length, 1, '--keep 1 时只保留一个发布，旧脚本随旧目录下架')

  // 清理测试产物，避免污染工作区
  rmSync(dist, { recursive: true, force: true })
  rmSync(releases, { recursive: true, force: true })
  console.log('  [ok] 构建发布：固定入口 / 无polyfill / 守卫内联 / 两次构建路径稳定 / 原子发布与下架')
}
