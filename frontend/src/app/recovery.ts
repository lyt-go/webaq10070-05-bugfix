import { listRows } from '@/data/local-store'
import {
  emitRecoveryNotices,
  reconcileLedger,
  takeReloadFlag,
  type RecoveryNotice,
} from '@/data/recovery-ledger'

/**
 * 发布恢复与未完成确认的统一对账入口。
 * - 启动恢复守卫若触发过一次自动刷新，这里只做一次提示（刷新本身不重复任何业务动作）；
 * - 台账里 pending 的确认动作，对照 localStorage 里的真实记录辨认是否已落盘：
 *   已确认 -> 告知编辑该操作已成功，无需重办；未确认 -> 明确提示操作未完成，可手动再点一次；
 * - 只在本地存储上计算，不发起任何网络请求，也不会重复登记 / 重复确认。
 */
export function runRecoveryChecks(): RecoveryNotice[] {
  // 恢复对账是启动附加逻辑：任何异常都不应阻断工作台本身的加载。
  try {
    const notices: RecoveryNotice[] = []

    if (takeReloadFlag()) {
      notices.push({
        kind: 'recovered',
        text: '检测到旧发布版本的失效脚本，已从原地址自动刷新到当前版本，原有数据保持不变。',
      })
    }

    const { landed, unfinished } = reconcileLedger((moduleKey, recordId, status) =>
      listRows(moduleKey).some((row) => Number(row.id) === recordId && row.status === status),
    )

    for (const entry of landed) {
      notices.push({
        kind: 'landed',
        text: `模块「${entry.moduleKey}」记录 #${entry.recordId} 的「${entry.action}」在刷新前已成功落盘，状态为已确认，未重复执行。`,
      })
    }
    for (const entry of unfinished) {
      notices.push({
        kind: 'unfinished',
        text: `模块「${entry.moduleKey}」记录 #${entry.recordId} 的「${entry.action}」此前未完成落盘，当前仍为待确认状态，请核对后手动重新确认。`,
      })
    }

    emitRecoveryNotices(notices)
    return notices
  } catch (error) {
    console.warn('[recovery] 启动对账未完成，不影响工作台正常使用：', error)
    return []
  }
}
