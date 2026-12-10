/*
 * 启动恢复守卫的单测：在 Node vm 里伪造浏览器环境，验证
 *  1. 资源 404 时只自动刷新一次并写入 sessionStorage 记账；
 *  2. 记账已存在时不再刷新，改为展示手动重试面板（不出现刷新死循环）；
 *  3. 动态 import 失败走同一条恢复路径；
 *  4. 健康加载（无错误事件）不触发任何刷新或额外请求。
 */
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const guardSource = readFileSync(join(here, '..', 'boot-recovery.js'), 'utf8')

function createFakeBrowser({ flagged = false } = {}) {
  const listeners = {}
  const sessionStore = new Map(flagged ? [['build-trace-desk:reload-once', '1']] : [])
  const appended = []
  let reloadCount = 0
  const documentElement = { appendChild: (node) => appended.push(node) }
  const context = {
    sessionStorage: {
      getItem: (key) => (sessionStore.has(key) ? sessionStore.get(key) : null),
      setItem: (key, value) => sessionStore.set(key, String(value)),
      removeItem: (key) => sessionStore.delete(key),
    },
    location: { reload: () => { reloadCount += 1 } },
    window: null,
    document: {
      body: { appendChild: (node) => appended.push(node) },
      documentElement,
      addEventListener: () => {},
      createElement: (tag) => ({
        tag,
        style: { cssText: '' },
        innerHTML: '',
        setAttribute: () => {},
        querySelector: () => ({ addEventListener: () => {} }),
      }),
      getElementById: () => null,
    },
    Node: { TEXT_NODE: 3 },
    console,
  }
  context.window = context
  context.window.addEventListener = (type, handler) => {
    ;(listeners[type] ||= []).push(handler)
  }
  context.document.addEventListener = () => {}
  vm.createContext(context)
  vm.runInContext(guardSource, context)
  return {
    context,
    fireError: (target) => {
      for (const handler of listeners.error || []) handler({ target })
    },
    fireRejection: (message) => {
      for (const handler of listeners.unhandledrejection || []) handler({ reason: new Error(message) })
    },
    get reloadCount() {
      return reloadCount
    },
    appended,
    sessionStore,
  }
}

export function runBootGuardTests() {
  // 1. 旧哈希脚本加载失败 -> 自动刷新一次
  const first = createFakeBrowser()
  first.fireError({ tagName: 'SCRIPT', src: 'https://host/assets/app-OLDHASH.js' })
  assert.equal(first.reloadCount, 1, '旧脚本 404 后应自动刷新一次')
  assert.equal(first.sessionStore.get('build-trace-desk:reload-once'), '1', '应写入一次性刷新记账')

  // 2. 已经刷新过仍失败 -> 不再刷新，展示手动面板
  const second = createFakeBrowser({ flagged: true })
  second.fireError({ tagName: 'LINK', href: 'https://host/assets/app-OLDHASH.css' })
  assert.equal(second.reloadCount, 0, '刷新记账存在时不得再次自动刷新')
  assert.equal(second.appended.length, 1, '应挂载手动重试面板')
  assert.equal(second.appended[0].id, 'boot-recovery-panel')

  // 3. 动态 import 混装失败 -> 触发一次自动恢复
  const third = createFakeBrowser()
  third.fireRejection('Failed to fetch dynamically imported module: /assets/chunk-old.js')
  assert.equal(third.reloadCount, 1, '动态 import 失败应触发自动恢复')

  // 4. 与应用资源无关的错误事件不应触发刷新
  const healthy = createFakeBrowser()
  healthy.fireError({ tagName: 'DIV' })
  healthy.fireError({ tagName: 'SCRIPT', src: 'https://third-party.example/tracker.js' })
  assert.equal(healthy.reloadCount, 0, '健康页面或外部资源错误不得触发刷新')

  // 5. 无任何错误时零副作用
  const idle = createFakeBrowser()
  assert.equal(idle.reloadCount, 0)
  assert.equal(idle.appended.length, 0)

  console.log('  [ok] 启动恢复守卫：单次自动刷新 / 失败回退面板 / 动态import恢复 / 健康零请求')
}
