#!/usr/bin/env node
/*
 * 发布脚本：构建并原子切换发布版本，避免新旧发布混装。
 *
 * 流程：
 *   1. 以时间戳版本号执行一次 vite build，产物进入独立目录 releases/<version>/；
 *   2. 校验每个 HTML 入口引用的固定入口文件（app.js / desk.js）确实存在；
 *   3. 用「写临时符号链接再 rename」的方式原子切换 releases/current，
 *      切换完成后任何请求拿到的都是同一个完整版本，不存在半新半旧；
 *   4. 仅保留最近 --keep 个发布，更旧的发布目录连同旧脚本整体下架，
 *      旧书签页面刷新后只会请求当前版本的固定入口，不再出现 404。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, renameSync, readdirSync, unlinkSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(here, '..')
const releasesDir = join(projectRoot, 'releases')
const keepArgIndex = process.argv.indexOf('--keep')
const keep = keepArgIndex >= 0 ? Number(process.argv[keepArgIndex + 1]) : 3
const version = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const versionDir = join(releasesDir, version)
const currentLink = join(releasesDir, 'current')
const tempLink = join(releasesDir, `current.tmp-${process.pid}`)

function fail(message) {
  console.error(`[publish] 发布失败：${message}`)
  process.exit(1)
}

if (existsSync(versionDir)) fail(`版本目录已存在：${versionDir}`)
mkdirSync(releasesDir, { recursive: true })

const env = { ...process.env, APP_VERSION: version }
console.log(`[publish] 开始构建版本 ${version}`)
execFileSync('npm', ['run', 'build'], { cwd: projectRoot, stdio: 'inherit', env })

// 构建产物默认落在 dist/，搬到独立发布目录后删除，避免 dist 与发布目录两份混放。
try {
  renameSync(join(projectRoot, 'dist'), versionDir)
} catch (error) {
  fail(`构建产物搬运失败：${error instanceof Error ? error.message : String(error)}`)
}

const emittedVersion = JSON.parse(readFileSync(join(versionDir, 'version.json'), 'utf8'))
if (emittedVersion.version !== version) fail('version.json 版本号与发布目录不一致')
for (const entry of ['index.html', 'desk.html', 'app.js', 'desk.js']) {
  if (!existsSync(join(versionDir, entry))) fail(`发布目录缺少必需文件：${entry}`)
}

// 原子切换 current：rename 在同一文件系统上是原子操作，请求侧不会看到中间态。
if (existsSync(tempLink)) unlinkSync(tempLink)
symlinkSync(versionDir, tempLink, 'dir')
renameSync(tempLink, currentLink)
console.log(`[publish] current 已切换到 ${version}`)

// 清理旧发布：current 之外只保留最近 keep-1 个目录，旧脚本随目录整体下架。
const versions = readdirSync(releasesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
  .reverse()
const removable = versions.slice(keep)
for (const oldVersion of removable) {
  rmSync(join(releasesDir, oldVersion), { recursive: true, force: true })
  console.log(`[publish] 已下架旧发布：${oldVersion}`)
}

console.log(`[publish] 完成。当前版本 ${version}，保留发布 ${Math.min(versions.length, keep)} 个。`)
console.log('[publish] 启动服务：node scripts/serve-release.mjs')
