# dsh-agent-router 实施方案与产品演进路线

> **状态：历史归档。** 本文记录 `1.1.0 → 1.3.0` 的设计与接力计划，版本号、能力清单与配置
> 结构已过期；当前行为以 `README.md` / `README.en.md` 与代码为准。

> 文档版本：v1.3.0  
> 仓库地址：https://github.com/qingxuan233/dsh-agent-router  
> 更新日期：2026-11-29  

本文档记录 `dsh-agent-router` 的架构设计、已落地改进（v1.1.0 → v1.3.0）以及面向社区与 DSH Plugin Market 持续迭代的接力计划，供后续开发、测试与发布接力使用。

---

## 一、核心架构与模块职责

`dsh-agent-router` 是面向 **DeepSeek Harness（DSH）** 的零外部运行时依赖 Bundle 插件，负责将 **DSH 原生子智能体** 与 **本机外部 CLI（`claude`、`codex`、`gemini`、`opencode`）** 统一调度到 **T1–T4 难度分层路由** 中。

| 文件 / 目录 | 职责 | 关键机制 |
|---|---|---|
| `index.js` | Host 主插件入口 | 导出 `Config`、`inject`、`apply`；注册 `router_plan` / `router_dispatch` / `router_continue` / `router_status`、系统提示词与 Typert RPC 服务 |
| `client.js` | Browser UI（零构建） | 挂载 `plugins.bundle.config`、`plugins.row.config` 与 `tool.call.toolview`（`router_dispatch`）；支持智能匹配、dry-run 试算、后台队列取消与 Worktree 状态展示 |
| `lib/config-schema.js` | 零依赖配置 Schema | 实现 `Standard Schema v1` + `Schemastery` 描述符（`Symbol.for('schemastery')`）与 `VolatileRef` 热更新 |
| `lib/classifier.js` | 难度分类与目录匹配 | 多维度特征打分（T1–T4 + domain + confidence），以及基于实时 `ctx.llm` 目录的 `recommendCatalogRoutes()` |
| `lib/cli-runners.js` | 本地 CLI 执行器 | CLI 探测、JSONC/TOML/JSON 配置模型读取、Windows `.cmd` shim 直解、流式进度提取、`taskkill /T /F` 树杀 |
| `lib/task-queue.js` | 有界异步 CLI 队列 | `CliTaskQueue` 控制后台 CLI 最大并发、排队/取消、`agent/disposed` 清理与 `followup`/`steer` 唤醒 |
| `lib/ledger.js` | 持久化账本与遥测 | `~/.dsh/agent-router/state.json` 原子写入、指数退避熔断冷却、EWMA 延迟/成功率 `routeMetrics` 与自适应排序 |
| `lib/worktree.js` | Git Worktree 隔离闭环 | 临时 Worktree 创建（记录 `baseCommit` + 保留子目录）、`readWorktreePatch()` 冲突预检、`mergeIsolatedWorktree()` 安全合入与清理 |
| `lib/integrations.js` | 生态联动 | 可选对接 `dsh-cost-meter`（预算/峰谷 2× 避让）与 `tokenMeter`/session 上下文占用压测 |
| `lib/typert.host.js` | Typert RPC 契约 | 注册 7 个 Host RPC 端点：`getState`、`saveConfig`、`resetConfig`、`clearCooldowns`、`testPlan`、`cancelRun`、`importLegacyConfig` |
| `scripts/verify-manifest.mjs` | 离线合规校验 | 校验 `package.json`、`dshhub`、locale、`docs/DETAIL*.md`、Typert RPC 对齐及全量 JS 语法 |
| `test/router.test.mjs` | 离线单元测试 | 覆盖分类器、CLI 解析、账本、队列、Config/configEditor、Worktree diff/merge、Client 渲染（18 项） |
| `test/cli-integration.mjs` | 真机 CLI 烟雾测试 | `npm run test:cli-smoke` 显式运行，探测并只读验证本机已安装的 CLI |

---

## 二、已完成里程碑（截至 v1.3.0）

### 1. 基础稳定与 DSH 0.2.2-rc.5 运行时适配（v1.1.0）
- **严格无损 JSON 输出**：新增 `toLosslessJson()` 清洗所有工具返回值中的 `undefined` / `NaN` / `-0`，解决 DSH 工具执行器 `value is not lossless JSON` 报错。
- **子智能体生命周期闭环**：派发时持久化 `childId` 与 `startedAt`，精确匹配 `subagent/end` 事件的 `info.id` 并提取 `lastAssistantMessage` 摘要；补充 `llm.resolveCallConfig` 预检与 `maxDepth` 传递。
- **SystemPrompt 与半激活防护**：补充 `systemPrompt.section()` 必需的有限数值 `order`（避免与 `dsh-system-prompt` 冲突导致 `apply()` 中断、RPC 服务丢失）。
- **Typert 注册去重与热升级兼容**：区分常规包名加载（交由 `dsh-typert-loader`）与非 Loader / `file:` 调试模式，支持新端点热补注册。
- **CLI 与 Windows 强化**：支持 `opencode.jsonc`（含注释与尾逗号）与多环境变量路径发现；补充 `--` 参数隔离、长/多行/前导 `-` Prompt 走 `stdin`；`opencode` 只读模式映射 `--agent plan`。

### 2. 配置规范化与 Worktree 闭环（v1.2.0 规划内容）
- **原生 `Config` + `configEditor`**：
  - 导出零依赖 `Config` Schema，在 DSH `Config.listConfigs` 中显示 `status: "schema"`。
  - 配置保存/重置优先经由 `ctx.get('configEditor').edit()` 持久化至 Profile `cordis.patch.yml`，非 Profile 环境自动降级至 `state.json`，UI 支持一键迁移旧配置。
- **Worktree Diff 与一键合入**：
  - `router_status` 新增 `inspect_worktree_diff`（完整 patch + `git merge-tree --write-tree` 冲突预检）与 `merge_worktree`（`squash` / `ff-only` / `merge` + 主仓脏文件冲突拦截 + 失败回滚 + 自动清理）。
  - 空改动 Worktree 执行后自动回收，新增 `prune_worktrees` 批量清理。

### 3. 异步 CLI 队列、自适应路由与市场规范（v1.3.0 规划内容）
- **异步后台调度与自定义工具卡片**：
  - `router_dispatch` 支持 `background: true`（或配置 `defaultBackground: true`）走 `CliTaskQueue` 有界并发队列，完成后通过 `followup` / `steer` 自动唤醒主智能体。
  - `router_status` 支持 `active_jobs` 与 `cancel_run`；`client.js` 注册 `tool.call.toolview`（`key: 'router_dispatch'`）渲染难度/路由/状态折叠卡片。
- **多维分类与 EWMA 自适应排序**：
  - 细化局部重构（T2）与跨模块/架构重构（T3）信号，引入路径数量统计（`>= 4` 加权）与分类 `confidence`。
  - 账本聚合 `routeMetrics`（EWMA 延迟、成本与近期成功率），在 `adaptiveRanking: true` 时动态降权低成功率或 T1 高延迟路线。
- **市场展示与 CI/CD 门禁**：
  - 新增 `docs/DETAIL.md` / `docs/DETAIL.zh.md` 单图预览文档与 `docs/preview.svg` / `docs/preview.zh.svg`。
  - `package.json` 补齐 `dshhub` 元数据、`os`、`publishConfig` 与 `prepublishOnly`。
  - 新增 `.github/workflows/ci.yml`（Linux + Windows / Node 20 + 24 矩阵验证 `verify`、`test`、`npm pack --dry-run`）与 `.github/workflows/release.yml`。

---

## 三、后续接力规划（Roadmap for v1.4.0+）

以下事项留待后续迭代继续推进，接手任务可直接从此清单认领：

### 1. 真机 Browser UI 与交互端到端验收（Priority: P0）
- **现状**：Host 逻辑、Typert Gateway 调用与 Client 渲染均已通过单元测试及 DSH 实机工具校验；但在完整 Electron/Browser 客户端中的可视化交互（配置编辑保存写入 `cordis.patch.yml`、`tool.call.toolview` 卡片折叠、后台任务进度刷新）尚需人工打开 GUI 走查一次。
- **接力步骤**：
  1. 彻底重启一次 DSH Desktop，使缓存的 `dsh.client` 与 `./typert` 更新为 v1.3.0；
  2. 打开 **插件 → 已安装 → dsh-agent-router**，检查 `docs/DETAIL.zh.md` 预览图、亮/暗主题显示与中英文切换；
  3. 点击「从本机已注册模型智能匹配」→「保存配置」，确认 `~/.dsh/profiles/desktop/cordis.patch.yml` 自动写入对应 `agent-router` 配置块；
  4. 在新对话中测试 `router_dispatch({ background: true, use_worktree: true, ... })` 及 `router_status({ action: "inspect_worktree_diff" | "merge_worktree" })`。

### 2. 流式推送与 `tool.call.toolview` 实时进度订阅（Priority: P1）
- **现状**：目前后台任务的进度更新写入 `store` 与 `queue`，`RouterDispatchToolView` 在工具 settled 时展示结果，运行中不会主动每秒拉取流式进度文本。
- **接力方向**：
  - 在 `lib/typert.host.js` 增加 `mode: 'stream'` 端点或轻量轮询接口 `getRunStatus({ runId })`；
  - 在 `RouterDispatchToolView` 检测到 `mode === 'cli-async'` 且状态为 `queued` / `running` 时以 1.5s 间隔刷新 `progress` 与 `elapsedMs`，终态自动停止，并提供卡片内「取消」按钮。

### 3. 本地 CLI 真实环境兼容性矩阵与重试诊断（Priority: P1）
- **现状**：`npm run test:cli-smoke` 已就绪，但本机实测 `claude` 因本地代理端口 `127.0.0.1:8317` 未响应而 90s 超时，`codex` / `opencode` 尚未完成端到端真实回合跑通。
- **接力方向**：
  - 在网络/代理正常时运行 `npm run test:cli-smoke`，验证 `claude`、`codex`、`opencode`、`gemini` 各自真实 `--output-format json` / `--json` 输出与 `router_continue` 续接；
  - 针对常见错误码（如 API 401/403 鉴权失败、429 限流、模型不存在）区分“**立即熔断并切换下一候选**”与“**用户配置错误无需重试**”，减少无效等待。

### 4. 发布 npm 与接入 DSH Plugin Market（Priority: P1）
- **接力步骤**：
  1. 确认 GitHub 仓库 Secrets 中配置了 `NPM_TOKEN`（或启用 npm Trusted Publishing OIDC）；
  2. 运行 `npm run prepublishOnly && npm pack --dry-run` 确认打包产物（当前 23 个文件 / ~247 KB）；
  3. 创建并推送版本 Tag（如 `git tag v1.3.0 && git push origin v1.3.0`），触发 `.github/workflows/release.yml` 自动发布至 npm；
  4. 提交包信息至社区 Plugin Market index（如 `dsh-market` / `moc-chen.cn`）完成收录验证。

### 5. `Config` 字段在通用表单中的交互增强（Priority: P2）
- 目前 `client.js` 接管了完整的插件配置面板；后续可在 `lib/config-schema.js` 中为关键数组项补充更细粒度的示例与校验错误信息，并在 `README.md` / `README.en.md` 中同步更新 v1.3.0 的新特性、后台队列参数与 `merge_worktree` 用法。
