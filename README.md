# 构建溯源审查台

登记构建产物溯源，核对编译版本中的依赖列表与签名摘要。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

### 发布与旧书签恢复

生产发布不走 `dist/` 直挂，而是用版本化目录 + 原子切换，避免新旧发布混装：

```bash
cd frontend
npm run publish:release   # 构建到 releases/<时间戳版本>/ 并原子切换 releases/current，默认保留最近 3 个发布
npm run serve:release     # 零依赖静态服务器托管 releases/current，支持 SPA 深链回退
```

- 入口脚本使用固定文件名 `app.js` / `desk.js`（不再带内容哈希），CSS 等资产仍带哈希长缓存；
  切换发布后，旧书签页面引用的旧哈希脚本会 404，而从原地址刷新一次即可拿到当前版本的固定入口。
- 每个 HTML 入口内联了启动恢复守卫（`scripts/boot-recovery.js`）：检测到本页脚本/样式加载失败时
  只自动从原地址刷新一次（`sessionStorage` 记账），仍失败则展示手动「重新加载」面板，不会刷新死循环；
  健康页面不产生任何额外请求。
- `releases/current` 用符号链接原子切换，旧发布目录按 `--keep` 数量整体下架，普通构建产物与依赖清单
  不会被恢复逻辑拖进重复请求。
- 确认类动作有幂等台账（`build-trace-desk:action-ledger`）：刷新、后退、前进后再次点击同一确认时，
  已落盘的操作会被明确拦截并提示，不会静默再确认一次；启动与 bfcache 恢复时自动对账，
  区分「已落盘」与「未完成」并在页面顶部提示。
- `npm run test:recovery` 覆盖构建产物、启动守卫、幂等台账、静态服务器四组自测。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 构建产物 | `artifact` | 构建产物 | 产物路径、编译版本、签名摘要 |
| 依赖清单 | `dep` | 依赖清单 | 包名、安装版本、许可类型 |
| 锁定文件 | `lock` | 锁定文件 | 文件路径、锁定算法、锁定版本 |
| 许可证审计 | `license` | 许可证审计 | 许可名称、使用范围、合规判定 |
| 漏洞记录 | `vuln` | 漏洞记录 | 漏洞编号、受影响包、严重等级 |
| 补丁管理 | `patch` | 补丁管理 | 补丁编号、目标版本、应用时刻 |
| 构建配置 | `config` | 构建配置 | 配置键、配置值、生效环境 |
| 流水线记录 | `pipeline` | 流水线记录 | 运行编号、触发人、执行时长 |
| 签名验证 | `sign` | 签名验证 | 签名对象、签名算法、验证结果 |
| 环境变量 | `env_var` | 环境变量 | 变量键、脱敏值、注入方式 |
| 镜像层 | `docker` | 镜像层 | 层摘要、创建指令、层体积 |
| 构建缓存 | `cache2` | 构建缓存 | 缓存键、命中次数、失效规则 |
| 回滚记录 | `rollback` | 回滚记录 | 回滚版本、原版本号、回滚原因 |
| 构建标签 | `tag` | 构建标签 | 标签名称、绑定提交、创建时刻 |
| 构建监控 | `monitor` | 构建监控 | 监控项、阈值、当前值 |
| 审计日志 | `audit` | 审计日志 | 操作人、操作名称、操作时刻 |
| 密钥扫描 | `secrets` | 密钥扫描 | 扫描对象、命中规则、处理方式 |
| 部署验证 | `deploy` | 部署验证 | 部署环境、验证脚本、通过标记 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `build-trace-desk:entries` 这一项，或调用 `resetModule(模块)`。
