/*
 * 动作幂等台账与 local-service 集成测试。
 * 用 esbuild 把 TS 源码（含 @ 别名）打成单个临时 ESM 后在 Node 里跑，
 * 单 bundle 保证 local-service 与测试代码共享同一份 local-store 模块实例与缓存。
 * 验证：
 *  1. 确认动作成功后再次触发被拦截且有明确提示，不会静默再确认；
 *  2. pending 台账在「已落盘 / 未落盘」两种磁盘状态下对账结论正确；
 *  3. 刷新记账键只消费一次；
 *  4. 撤回等非确认动作不受台账影响；
 *  5. localStorage 写入抛错时确认回执失败，台账不留虚假 confirmed。
 */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = join(here, '..', '..', 'src')
const workDir = mkdtempSync(join(tmpdir(), 'recovery-test-'))

async function loadHarness() {
  const outfile = join(workDir, 'harness.js')
  // 虚拟入口：三个模块在同一个 bundle 内，local-store 只有一份单例缓存。
  await build({
    stdin: {
      contents: [
        "export * as service from '@/api/local-service'",
        "export * as store from '@/data/local-store'",
        "export * as ledger from '@/data/recovery-ledger'",
      ].join('\n'),
      resolveDir: srcRoot,
      sourcefile: 'harness.ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile,
    define: { __APP_VERSION__: '"test-version"' },
    alias: { '@': srcRoot },
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}

function createStorage() {
  const map = new Map()
  const storage = {
    shouldThrow: false,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      if (storage.shouldThrow) throw new Error('QuotaExceededError')
      map.set(key, String(value))
    },
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  }
  return storage
}

export async function runLedgerTests() {
  const storage = createStorage()
  const session = createStorage()
  globalThis.window = { localStorage: storage, sessionStorage: session }
  globalThis.localStorage = storage
  globalThis.sessionStorage = session

  const { service, store, ledger } = await loadHarness()

  // 首次读取会把种子数据写进存储，先清空再开始，保证起点干净。
  store.listRows('lock')
  storage.clear()

  // ---- 台账原语：begin / complete / 去重查询 ----
  const token = ledger.beginAction('lock', 3, '确认锁定')
  let entries = ledger.readLedger()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].status, 'pending')
  assert.equal(ledger.findConfirmedAction('lock', 3, '确认锁定'), undefined, '未落盘前查不到 confirmed')

  ledger.completeAction(token, '已确认')
  const confirmed = ledger.findConfirmedAction('lock', 3, '确认锁定')
  assert.ok(confirmed, '落盘后应能查到 confirmed 台账')
  assert.equal(confirmed.status, 'confirmed')

  // 重新播种，准备 local-service 集成验证
  storage.clear()
  store.resetRows('lock')

  // ---- local-service 集成：重复确认被拦截，状态不重复流转 ----
  const before = service.listEntries('lock')
  const targetId = Number(before.items.find((row) => row.status === '待确认').id)
  const firstResult = service.runAction('lock', targetId, '确认锁定')
  assert.equal(firstResult.ok, true, '首次确认应成功')
  const afterFirst = store.listRows('lock').find((row) => Number(row.id) === targetId)
  assert.equal(afterFirst.status, '已确认')

  const secondResult = service.runAction('lock', targetId, '确认锁定')
  assert.equal(secondResult.ok, false, '刷新后重复确认必须被拦截')
  assert.match(secondResult.message, /已落盘|无需重复/)
  const afterSecond = store.listRows('lock').find((row) => Number(row.id) === targetId)
  assert.equal(afterSecond.status, '已确认', '记录状态保持不变，不产生第二次流转')

  // 批量确认重跑：已确认的不会被重复处理
  const batch = service.batchConfirm('lock')
  assert.equal(batch.failed, 0)
  const rerun = service.batchConfirm('lock')
  assert.equal(rerun.processed, 0, '无待确认记录时批量确认不应处理任何数据')

  // ---- 非确认动作（撤回）不受台账限制 ----
  const rollback = service.runAction('lock', targetId, '撤回记录')
  assert.equal(rollback.ok, true, '撤回动作应正常执行')
  assert.equal(store.listRows('lock').find((row) => Number(row.id) === targetId).status, '已撤回')

  // ---- 启动对账：已落盘的 pending 转 confirmed；未落盘的保留为未完成 ----
  storage.clear()
  store.resetRows('lock')
  const pendingToken = ledger.beginAction('lock', 99, '确认锁定')
  // 模拟另一页已把 #99 写成已确认
  const rows99 = store.listRows('lock')
  store.saveRows('lock', [...rows99, {
    id: 99, status: '已确认', pending: false, abnormal: false,
    '文件路径': 'package-lock.json', '锁定算法': 'SHA-512', '锁定版本': '9.9.9',
  }])
  let result = ledger.reconcileLedger((moduleKey, recordId, status) =>
    store.listRows(moduleKey).some((row) => Number(row.id) === recordId && row.status === status),
  )
  assert.equal(result.landed.length, 1, '磁盘上已确认的 pending 应辨认成已落盘')
  assert.equal(result.unfinished.length, 0)
  assert.equal(ledger.readLedger().find((entry) => entry.token === pendingToken).status, 'confirmed')

  // 未落盘场景
  storage.clear()
  store.resetRows('lock')
  ledger.beginAction('lock', 100, '确认锁定')
  result = ledger.reconcileLedger((moduleKey, recordId, status) =>
    store.listRows(moduleKey).some((row) => Number(row.id) === recordId && row.status === status),
  )
  assert.equal(result.landed.length, 0)
  assert.equal(result.unfinished.length, 1, '磁盘上仍是待确认时应辨认成未完成操作')

  // ---- 刷新记账键只消费一次 ----
  session.setItem(ledger.RELOAD_FLAG_KEY, '1')
  assert.equal(ledger.takeReloadFlag(), true)
  assert.equal(ledger.takeReloadFlag(), false, '记账键只能被消费一次，避免重复提示')

  // ---- 存储写入失败：回执失败且台账不记 confirmed ----
  storage.clear()
  store.resetRows('lock')
  storage.shouldThrow = true
  const failed = service.runAction('lock', 3, '确认锁定')
  assert.equal(failed.ok, false)
  assert.match(failed.message, /落盘失败/)
  storage.shouldThrow = false
  assert.equal(ledger.findConfirmedAction('lock', 3, '确认锁定'), undefined, '落盘失败不得留下虚假 confirmed 台账')
  assert.equal(store.listRows('lock').find((row) => Number(row.id) === 3).status, '待确认', '落盘失败不应改动记录状态')

  rmSync(workDir, { recursive: true, force: true })
  console.log('  [ok] 幂等台账：重复确认拦截 / 落盘对账 / 记账键单次消费 / 存储失败回滚')
}
