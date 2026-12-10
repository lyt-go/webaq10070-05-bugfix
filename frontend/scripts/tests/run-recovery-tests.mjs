/*
 * 发布恢复链路自测入口：node scripts/tests/run-recovery-tests.mjs
 * 四个测试组覆盖：构建产物、启动守卫、幂等台账、静态发布服务器。
 */
import { runBootGuardTests } from './boot-guard-test.mjs'
import { runLedgerTests } from './ledger-test.mjs'
import { runBuildAndPublishTests } from './build-publish-test.mjs'

const groups = [
  ['构建与发布产物', runBuildAndPublishTests],
  ['启动恢复守卫', runBootGuardTests],
  ['确认幂等台账', runLedgerTests],
]

// 服务器测试需要起子进程且不依赖构建，单独导入失败时给出明确报错。
let runServerTests
try {
  ;({ runServerTests } = await import('./server-test.mjs'))
} catch (error) {
  console.error('服务器测试模块加载失败：', error)
  process.exit(1)
}
groups.push(['静态发布服务器', runServerTests])

let failed = 0
for (const [name, runner] of groups) {
  console.log(`\n== ${name} ==`)
  try {
    await runner()
  } catch (error) {
    failed += 1
    console.error(`  [失败] ${name}：`, error)
  }
}

if (failed) {
  console.error(`\n${failed} 个测试组失败`)
  process.exit(1)
}
console.log('\n全部发布恢复测试通过')
