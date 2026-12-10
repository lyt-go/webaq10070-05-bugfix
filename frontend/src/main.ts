import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import './styles/global.css'
import { runRecoveryChecks } from './app/recovery'

const app = createApp(App)
app.use(router)
app.mount('#app')

// 启动时对账：识别刷新前已经落盘的确认，以及没能落盘的未完成操作。
// 挂载完成意味着新入口已正常工作，启动恢复守卫不再需要再次自动刷新。
runRecoveryChecks()

// 后退 / 前进命中 bfcache 时页面不会重新执行启动流程，需要重新对账一次，
// 让编辑在恢复的页面上直接看到哪些确认已落盘、哪些还未完成，而不是凭旧界面再点一次。
window.addEventListener('pageshow', (event) => {
  if (event.persisted) runRecoveryChecks()
})
