import type { ActionResult } from './types'

/**
 * 动作幂等台账：解决「页面上还有一次没走完的确认，刷新 / 后退 / 前进后又被点了一次」。
 * 与业务记录一样持久化在 localStorage：
 *  - pending：点击确认后、落盘完成前写入；正常情况下同一事件循环内立即转成 confirmed；
 *    若落盘中途浏览器崩溃 / 标签页被杀，重新加载时能辨认出这次操作「是否已落盘」。
 *  - confirmed：已落盘的确认动作，重复触发时直接拦截并给出明确提示，绝不静默再确认一次。
 */
const LEDGER_KEY = 'build-trace-desk:action-ledger'
// 与 scripts/boot-recovery.js 内联守卫使用的刷新记账键保持一致。
export const RELOAD_FLAG_KEY = 'build-trace-desk:reload-once'

export type LedgerStatus = 'pending' | 'confirmed'

export type LedgerEntry = {
  token: string
  moduleKey: string
  recordId: number
  action: string
  status: LedgerStatus
  createdAt: number
  confirmedAt?: number
  message?: string
}

const LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000
const LEDGER_LIMIT = 100

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function readLedger(): LedgerEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(LEDGER_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as LedgerEntry[]) : []
  } catch {
    return []
  }
}

function writeLedger(entries: LedgerEntry[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  // 清理过期项并限制总量，普通构建产物 / 依赖清单的读写不会经过这里，台账不会无限膨胀。
  const cutoff = Date.now() - LEDGER_TTL_MS
  const fresh = entries.filter((entry) => Number(entry.createdAt) >= cutoff)
  const trimmed = fresh.length > LEDGER_LIMIT ? fresh.slice(fresh.length - LEDGER_LIMIT) : fresh
  // 台账写失败不应阻断主业务（存储不可用时业务数据本身也无法落盘，由 saveRows 统一报错）。
  try {
    window.localStorage.setItem(LEDGER_KEY, JSON.stringify(trimmed))
  } catch {
    /* 存储配额 / 隐私模式：忽略，本次确认仍以业务记录落盘结果为准 */
  }
}

export function beginAction(moduleKey: string, recordId: number, action: string): string {
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const entries = readLedger()
  entries.push({ token, moduleKey, recordId, action, status: 'pending', createdAt: Date.now() })
  writeLedger(entries)
  return token
}

export function completeAction(token: string, message: string): void {
  const entries = readLedger()
  const target = entries.find((entry) => entry.token === token)
  if (!target) return
  target.status = 'confirmed'
  target.confirmedAt = Date.now()
  target.message = message
  writeLedger(entries)
}

export function failAction(token: string): void {
  const entries = readLedger().filter((entry) => entry.token !== token)
  writeLedger(entries)
}

/**
 * 同一模块、同一条记录、同一个确认动作只允许成功一次。
 * 后退 / 前进 / 刷新后再次点击时返回拦截结果，而不是再走一遍状态流转。
 */
export function findConfirmedAction(
  moduleKey: string,
  recordId: number,
  action: string,
): LedgerEntry | undefined {
  return readLedger().find(
    (entry) =>
      entry.moduleKey === moduleKey &&
      entry.recordId === recordId &&
      entry.action === action &&
      entry.status === 'confirmed',
  )
}

/**
 * 启动 / bfcache 恢复时对账：pending 项需要对照磁盘上的真实状态辨认结论。
 * 已落盘（记录已是确认态）-> 转 confirmed；仍是待确认 -> 判定为未完成，给出可重新操作的提示。
 */
export function reconcileLedger(
  isRecordStatus: (moduleKey: string, recordId: number, status: string) => boolean,
): { landed: LedgerEntry[]; unfinished: LedgerEntry[] } {
  const entries = readLedger()
  if (!entries.length) return { landed: [], unfinished: [] }
  const landed: LedgerEntry[] = []
  const unfinished: LedgerEntry[] = []
  let changed = false
  for (const entry of entries) {
    if (entry.status !== 'pending') continue
    if (isRecordStatus(entry.moduleKey, entry.recordId, '已确认')) {
      entry.status = 'confirmed'
      entry.confirmedAt = Date.now()
      entry.message = '恢复时核对到该确认已落盘'
      landed.push(entry)
      changed = true
    } else {
      unfinished.push(entry)
    }
  }
  if (changed) writeLedger(entries)
  return { landed, unfinished }
}

export function takeReloadFlag(): boolean {
  if (typeof window === 'undefined' || !window.sessionStorage) return false
  try {
    const flagged = sessionStorage.getItem(RELOAD_FLAG_KEY) === '1'
    if (flagged) sessionStorage.removeItem(RELOAD_FLAG_KEY)
    return flagged
  } catch {
    return false
  }
}

/** 供页面提示条消费的恢复通知；普通加载没有任何可通知内容，也不会产生请求。 */
export type RecoveryNotice = { kind: 'landed' | 'unfinished' | 'recovered'; text: string }

type NoticeListener = (notices: RecoveryNotice[]) => void
const listeners = new Set<NoticeListener>()
let latest: RecoveryNotice[] = []

export function emitRecoveryNotices(notices: RecoveryNotice[]): void {
  if (!notices.length) return
  latest = [...latest, ...notices].slice(-10)
  for (const listener of listeners) listener(clone(latest))
}

export function subscribeRecoveryNotices(listener: NoticeListener): () => void {
  listeners.add(listener)
  listener(clone(latest))
  return () => {
    listeners.delete(listener)
  }
}

export function clearRecoveryNotices(): void {
  latest = []
  for (const listener of listeners) listener([])
}

export function buildDuplicateResult(entry: LedgerEntry): ActionResult {
  return {
    ok: false,
    message: `该确认此前已落盘（${new Date(entry.confirmedAt ?? entry.createdAt).toLocaleString()}），未重复执行`,
  }
}
