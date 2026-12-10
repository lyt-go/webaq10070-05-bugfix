/*
 * 启动恢复守卫（由 vite 插件以内联 <script> 注入每个 HTML 入口，本身不产生任何请求）。
 * 场景：发布切换后，用户手里的旧页面还引用着已下架的旧版脚本/样式，浏览器直接 404 白屏。
 * 策略：
 *   1. 捕获到本页脚本/样式等静态资源加载失败 -> 仅自动从原地址重新加载一次（sessionStorage 记账）；
 *   2. 重新加载后仍失败（混装窗口等）-> 不再循环刷新，展示手动重试面板；
 *   3. 捕获动态 import 失败，同样走一次自动恢复；
 *   4. 健康页面零失败时不会发起任何额外请求，版本清单 version.json 只供运维核对，不在此拉取。
 * 记账键与 src/data/recovery-ledger.ts 的 RELOAD_FLAG_KEY 保持一致。
 */
(function () {
  var RELOAD_FLAG_KEY = 'build-trace-desk:reload-once';
  var alreadyReloaded = false;
  try { alreadyReloaded = sessionStorage.getItem(RELOAD_FLAG_KEY) === '1'; } catch (error) { /* 隐私模式等场景下忽略 */ }

  function showFallbackPanel() {
    if (document.getElementById('boot-recovery-panel')) return;
    var box = document.createElement('div');
    box.id = 'boot-recovery-panel';
    box.setAttribute('role', 'alert');
    box.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:2147483647',
      'display:flex', 'flex-direction:column', 'align-items:center', 'justify-content:center',
      'gap:16px', 'padding:32px', 'background:#f7f8f7', 'color:#1f2d24',
      'font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif', 'text-align:center',
    ].join(';');
    box.innerHTML =
      '<div><strong style="font-size:18px">工作台已切换到新发布版本</strong>' +
      '<div style="color:#5a6b60;margin-top:8px;max-width:34em">旧版脚本已下架，当前页面无法继续运行。数据仍保存在本机浏览器中，请重新加载进入新版本，原有模块与已确认记录不会丢失。</div></div>' +
      '<button type="button" style="padding:9px 22px;border:0;border-radius:8px;background:#2f6b46;color:#fff;font-size:15px;cursor:pointer">重新加载</button>';
    var mount = function () {
      (document.body || document.documentElement).appendChild(box);
      box.querySelector('button').addEventListener('click', function () { location.reload(); });
    };
    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
  }

  function recoverFromStaleAsset() {
    if (alreadyReloaded) { showFallbackPanel(); return; }
    alreadyReloaded = true;
    try { sessionStorage.setItem(RELOAD_FLAG_KEY, '1'); } catch (error) { /* 忽略存储异常，仍然尝试刷新 */ }
    location.reload();
  }

  function isAppAsset(target) {
    if (!target || target === window) return false;
    var tag = String(target.tagName || '');
    if (tag !== 'SCRIPT' && tag !== 'LINK' && tag !== 'IMG') return false;
    var url = String(target.src || target.href || '');
    return url.indexOf('/assets/') !== -1 || /\/(?:app|desk|chunk-)[^/]*\.(?:js|css)$/.test(url);
  }

  // 资源加载错误不冒泡，只能在捕获阶段拦截 window 上的 error。
  window.addEventListener('error', function (event) {
    if (isAppAsset(event.target)) recoverFromStaleAsset();
  }, true);

  // 混装期间动态 import 旧 chunk 失败时（Chrome/Firefox/Safari 文案不同），走同一条恢复路径。
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    var message = String((reason && reason.message) || reason || '');
    if (/dynamically imported module|module script failed|error loading module/i.test(message)) {
      recoverFromStaleAsset();
    }
  });
})();
