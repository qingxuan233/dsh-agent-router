# dsh-agent-router 架构诊断与产品化推进方案

> **状态：历史归档。** 本文是 `1.3.0` 时期的只读诊断记录，部分结论（文件行数、固定四档、
> 旧 RPC 数量）已随版本演进失效；当前架构与行为以 `README.md` 和代码为准。

> 版本基线：`dsh-agent-router@1.3.0`（commit `30306fb`）
> 运行环境：本机 DSH `0.2.2-rc.5`、Node `24.16.0`
> 本文范围：**只读诊断 + 方案**，本轮不改动任何代码。
> 证据均标注文件与行号；官方规范以本机安装的 `@deepseek-ai/dsh` 文档与包清单为准。

---

## 0. 结论摘要

1. **功能闭环已经成立，但不是“可持续演进”的结构。** `index.js`（1435 行）与 `client.js`（1195 行）都是单文件巨型模块，配置默认值、模型评分、参数校验分散在 5 处以上，修改一个策略需要同步改 Host、Client、Schema、测试四侧。
2. **v1.3.0 的测试与打包基线是健康的。** `npm run verify` 通过；`npm test` 18/18 通过；`npm pack --dry-run` 为 24 个文件、67,926 B tarball、258,662 B 解包体积。
3. **存在一组会直接导致用户配置丢失的正确性缺陷。** `sanitizeConfigInput()` 返回值漏掉 `maxRuns` 与 `ledgerFile`，从插件详情页保存配置会静默重置这两个字段；`cooldownMs` 的下限在 Schema 与运行时分别是 5000 与 1000。
4. **与 DSH 官方推荐的差距主要集中在“清单语义、配置表单、后台任务、客户端依赖边”四处。** 其中 `dshhub`、`dsh.compatibility.dshReleases` 不是 DSH 消费的字段；官方插件索引使用独立的 `index.json`（`format: 1`）；后台任务官方入口是 `ctx.jobs.start()`，当前自研 `CliTaskQueue` 绕过了 Job 生命周期与 UI 可见性。
5. **`docs/IMPLEMENTATION_PLAN.md` 的“已完成/规划”标注已与实际发布状态漂移。** v1.3.0 已提交发布，但文档仍写“v1.3.0 规划内容”；打包文件数写 23、实际 24。
6. **最大的验证缺口不是单测，而是“真实 DSH 加载 + 真实 GUI 走查”。** 现有 Host 测试全部基于 `fakeCtx` 模拟；CI 不启动 DSH，也不运行 `test:cli-smoke`，因此清单/加载器/Settings 表单类问题无法在合并前暴露。

---

## 1. 基线验证（实测）

| 检查 | 命令 | 结果 |
|---|---|---|
| 清单与语法校验 | `npm run verify` | OK：7 个 RPC 端点、locale 与资源校验通过 |
| 单元测试 | `npm test` | 18 passed / 0 failed |
| 打包体积 | `npm pack --dry-run --json` | 24 files，67,926 B，unpacked 258,662 B |
| 本机安装形态 | `~/.dsh/profiles/desktop/package.json` | `"dsh-agent-router": "link:E:/git_code/dsh-agent-router"`，已列入 `dsh.profile.bundles` |
| Profile 覆盖配置 | `~/.dsh/profiles/desktop/cordis.patch.yml` | **没有** `agent-router` 配置块，当前实际运行在默认策略上 |
| 真实 DSH 启动验证 | CI / 本地脚本 | **不存在**；测试使用 `test/router.test.mjs:177` 的 `fakeCtx` |

---

## 2. 现有架构与目录解构

### 2.1 目录职责（实测行数）

| 文件 / 目录 | 行数 | 实际职责 | 耦合点 |
|---|---:|---|---|
| `index.js` | 1435 | Host 组合根：配置持久化、候选构建、4 个工具、系统提示词、Typert RPC | 直接依赖全部 `lib/*`；工具定义内嵌业务逻辑 |
| `client.js` | 1195 | 浏览器单文件：i18n 字典、CSS、配置编辑器、摘要、`router_dispatch` 卡片、RPC 挂载 | 复制 Host 的评分/默认值逻辑；手写 RPC 描述符 |
| `lib/classifier.js` | 267 | T1–T4 分类、默认路由链、模型评分、目录推荐 | 默认策略的**第一份事实源** |
| `lib/cli-runners.js` | 716 | 4 个 CLI 的探测、配置读取、argv 构建、进程执行、输出解析 | 一个文件承担 4 个后端 + 进程 + 解析 |
| `lib/config-schema.js` | 326 | 手写 Schemastery/Standard Schema 垫片、`VolatileRef`、校验 | 与官方 `@deepseek-ai/schemastery` 序列化格式不同 |
| `lib/ledger.js` | 293 | 运行账本、冷却、EWMA、旧版 `state.config` | 同时承担“遥测”与“旧配置存储”两种职责 |
| `lib/task-queue.js` | 187 | 自研有界并发队列、取消、父会话清理 | 与官方 `ctx.jobs` 功能重叠 |
| `lib/integrations.js` | 162 | `dsh-cost-meter` / `tokenMeter` 特性探测 | 通过 `ctx.get()` 弱契约耦合 |
| `lib/worktree.js` | 247 | Worktree 创建、diff、冲突预检、合入、清理 | 状态仅存在账本 |
| `lib/typert.host.js` | 71 | 手写 7 个 RPC 描述符 | 与 `client.js` 描述符必须手工保持一致 |
| `scripts/verify-manifest.mjs` | 82 | 离线清单/资源/RPC 对齐/语法校验 | 校验的是自研 `dshhub` 约定 |
| `test/router.test.mjs` | 847 | 18 个测试 | 单个大文件；Host 侧全为模拟上下文 |
| `test/cli-integration.mjs` | 43 | 真机 CLI 烟雾测试 | CI 未执行 |
| `locale/{en,zh}.json` | 各 7 | 插件市场展示元数据 | 仅 2 种语言 |

### 2.2 `index.js` 内部结构（按行号）

| 区块 | 行号 | 说明 |
|---|---|---|
| 导出入口 | `59-65` | `Config`、`inject`；**缺少 `export const name`** |
| 无损 JSON | `80-106` | `toLosslessJson()` |
| 会话/目录读取 | `108-201` | 父路由、白名单、`ctx.llm` 目录、可达性判断 |
| 候选构建 | `206-327` | `buildCandidates()`：后端偏好、交错排序、冷却过滤 |
| 生态策略 | `329-373` | EWMA、峰谷、预算、上下文压力 |
| 插件入口 | `375-377` | `apply()` 只转调 `install()` |
| 配置清洗 | `379-432` | `sanitizeConfigInput()`（漏字段问题所在） |
| 目录详情 | `434-458` | `listDetailedCatalog()` |
| 组合根 | `460-1501` | `install()`：Store、Queue、Config 订阅、Profile 编辑器、4 个工具、系统提示词、RPC |
| 工具注册 | `660-1360` | `router_plan` / `router_dispatch` / `router_continue` / `router_status` |
| 系统提示词 | `1362-1381` | 固定 order 兜底 2810 |
| RPC 服务 | `1383-1500` | 7 个方法 + `typertRemote` + 动态 `ctx.inject(['typert'])` |

**判断**：`install()` 一个函数超过 1000 行，混合了“组合、配置、路由、执行、UI 支撑”五种变化原因，违反单一职责；但工具注册依赖同一闭包状态（`store`、`queue`、`baseConfig`），拆分时必须先把状态收敛为显式对象。

### 2.3 `client.js` 内部结构

| 区块 | 行号 | 说明 |
|---|---|---|
| 模块注册 | `4-16` | `window.__ModuleLoader__.load` |
| RPC 描述符 | `22-44` | 手写 host/client 双侧契约 |
| i18n 字典 | `58-254` | 8 种语言写死，非 en/zh 全部回退英文 |
| CSS | `256-295` | 约 40 条选择器内联 |
| 评分复制 | `355-378` | `scoreModelClient()` 与 `lib/classifier.js:232` 重复 |
| 智能草稿 | `380-429` | 自动匹配模型链 |
| 摘要/编辑器 | `431-1167` | `RouterSummary`、`RouterEditor` 巨型组件 |
| 工具卡片 | `1182-1218` | `RouterDispatchToolView` |
| Slot 挂载 | `1220-1247` | `plugins.bundle.config`、`plugins.row.config`、`tool.call.toolview` |

### 2.4 重复与耦合热点

1. **默认策略有 5 份事实源**
   - `lib/classifier.js:14-92` `DEFAULT_TIER_POLICIES`
   - `lib/config-schema.js:152-203` 根 Schema 默认值
   - `index.js:462-473` `buildBaseConfig()`
   - `index.js:379-432` `sanitizeConfigInput()`
   - `client.js:14-16`、`355-378` 前端常量与评分
   → 任何策略调整都可能只改到其中一份。

2. **模型评分逻辑双份实现**：`lib/classifier.js:232-259` 与 `client.js:355-378` 规则几乎相同，但 T3/T4 已出现细微差异（Host 有 `parentModel` 异构加分，Client 没有）。

3. **配置钳制阈值不一致**：
   - `cooldownMs`：Schema 最小 `5000`（`lib/config-schema.js:183`），运行时最小 `1000`（`index.js:470`）。
   - `defaultTimeoutMs`：工具参数允许 `5000`（`index.js:766`），配置 Schema 最小 `10000`（`lib/config-schema.js:188`）。

4. **配置保存丢字段**：`sanitizeConfigInput()` 返回对象未包含 `maxRuns`、`ledgerFile`（`index.js:420-431`），`saveRouterConfig()` 会把这份对象写入 Profile 并 `Object.assign(baseConfig, next)`（`index.js:528-541`），导致用户自定义账本路径与保留条数被静默重置。

5. **Typert 契约双侧手写**：`lib/typert.host.js:56-77` 与 `client.js:22-44` 必须靠 `scripts/verify-manifest.mjs:66-72` 的正则比对保持同步；官方推荐由生成器产出 Host/Client 两侧描述符。

6. **旧配置与 Profile 双写**：`saveRouterConfig()` 在无 Profile 编辑器时退回 `store.setConfig(next)`（`index.js:536-538`），而 `ledger.js` 同时持有 `state.config`，与“Profile 单一事实源”目标冲突。

7. **后台队列与官方 Job 运行时重叠**：`lib/task-queue.js` 自管并发/取消/父会话清理；`index.js:1073-1103` 通过 `followup`/`steer` 唤醒父会话，未进入 Session `job/registered` / `job/settled` 记录。

---

## 3. 对 `docs/IMPLEMENTATION_PLAN.md` 的对照结论

### 3.1 已完成里程碑

| 计划项 | 计划位置 | 代码证据 | 结论 |
|---|---|---|---|
| 无损 JSON 输出 | `IMPLEMENTATION_PLAN.md:36` | `index.js:80-106`，测试 `router.test.mjs` 第 12 项 | ✅ 已完成 |
| 子智能体生命周期闭环 | `:37` | `index.js:592-633` 监听 `subagent/end`；测试第 12 项 | ✅ 已完成（仅模拟环境验证） |
| SystemPrompt 有限 order | `:38` | `index.js:1363-1381` | ✅ 已完成 |
| Typert 去重/热升级 | `:39` | `index.js:1475-1500` | ⚠️ 已完成，但“兼容包”二次注册属临时方案 |
| CLI/Windows 强化 | `:40` | `lib/cli-runners.js:47-79`、`699-716` | ✅ 已完成 |
| 原生 `Config` + `configEditor` | `:44-45` | `lib/config-schema.js`、`index.js:500-554` | ⚠️ 功能可用，但 Schema 为手写垫片，且有丢字段 Bug |
| Worktree diff/一键合入 | `:47-48` | `lib/worktree.js:141-267`、`index.js:1290-1336` | ✅ 已完成（仅模拟环境验证） |
| 异步 CLI 队列 + 工具卡片 | `:52-53` | `lib/task-queue.js`、`index.js:1051-1115`、`client.js:1233-1237` | ✅ 已完成，但未使用官方 `ctx.jobs` |
| 多维分类 + EWMA | `:54-56` | `lib/classifier.js:94-181`、`lib/ledger.js:277-317` | ✅ 已完成 |
| 市场展示与 CI/CD | `:57-60` | `docs/DETAIL*.md`、`.github/workflows/*` | ⚠️ 部分偏离：`dshhub` 非 DSH 官方清单字段 |

### 3.2 Roadmap 未完成项

| Roadmap 项 | 计划位置 | 现状证据 | 结论 |
|---|---|---|---|
| 真机 Browser UI 端到端验收（P0） | `:68-74` | 无真实 DSH 启动脚本；测试全为 `fakeCtx` | ❌ 未完成 |
| 流式进度 + `getRunStatus`（P1） | `:76-80` | `lib/typert.host.js:73` 仅 7 个端点，无 `getRunStatus`；卡片仅在 settled 展示 | ❌ 未完成 |
| CLI 真实兼容矩阵（P1） | `:82-86` | `test/cli-integration.mjs` 存在，但 CI 未执行 | ❌ 未完成 |
| npm 发布与市场收录（P1） | `:88-93` | `release.yml` 存在；仓库侧无发布/收录证据 | ⚠️ 仅仓库准备完成 |
| Config 表单交互增强（P2） | `:95-96` | README 已同步 v1.3.0 特性（`README.md:32-34`）；Schema 示例未增强 | ⚠️ 部分完成 |

### 3.3 文档漂移

- `IMPLEMENTATION_PLAN.md:50` 仍称 v1.3.0 为“规划内容”，但 git 已有 `30306fb feat(v1.3.0)`。
- `IMPLEMENTATION_PLAN.md:91` 写“23 个文件 / ~247 KB”，实测 24 个文件 / 258,662 B。
- `IMPLEMENTATION_PLAN.md:57-60` 把“市场规范”与 `dshhub` 绑定，但 DSH 官方并不消费 `dshhub`。

---

## 4. 与 DSH 官方推荐规范的差距（有证据）

### 4.1 Bundle / Manifest

官方依据：
- `@deepseek-ai/dsh/docs/user/develop/basic/publish.md`：bundle 通过 `dsh.bundle.patch` 贡献层；兼容性只读 `engines.dsh`。
- `docs/subsystems/client-modules.md:94`：声明 `dsh.client` 且导出 `exports["./client"]`。
- `docs/user/guide/plugin-market.md`：官方插件索引是 `index.json`（`format: 1`），不是 `package.json` 的 `dshhub`。

| # | 差距 | 证据 | 影响 | 优先级 |
|---|---|---|---|---|
| M1 | `index.js` 未导出 `name` | `index.js:59-65`、`:375` | 官方插件模板以 `name` 作为插件标识/诊断名；当前依赖 patch 行 `name` 兜底 | P1 |
| M2 | `engines.node: ">=20"` 低于 DSH 要求 | `package.json:106-109`；DSH `package.json` 为 `>=24.9.0`；CI 矩阵仍测 Node 20（`.github/workflows/ci.yml:14`） | Node 20 环境无法承载真实 DSH，CI 给出错误信心 | P0 |
| M3 | `dshhub` 不是 DSH 清单字段 | `package.json:79-105`；在 `@deepseek-ai/dsh@0.2.2-rc.5` 安装包中检索不到消费方 | `verify-manifest.mjs:30` 校验的是私有约定，不能证明市场合规 | P0 |
| M4 | `dsh.compatibility.dshReleases` 非官方字段 | `package.json:72-77` | 与 `engines.dsh` 语义重复，易漂移 | P1 |
| M5 | 未声明 `peerDependencies`/`devDependencies` 的 DSH 共享包 | `package.json` 无 `dependencies`/`peerDependencies` | 官方要求共享实例的包同时放 peer + dev；当前仅靠运行时 `ctx`，无类型/版本护栏 | P2 |
| M6 | 官方 `dsh.client.inject` 依赖边不完整 | `package.json:63-71` 只列 plugin-manager / api-remotes / client-locale；未列 `@deepseek-ai/dsh-client-ui-tool`（`tool.call.toolview` 的 owner）与 `@deepseek-ai/dsh-client-ui-renderer`（`slots` 提供方） | 工具卡片/插槽可能依赖传递顺序，冷启动或裁剪 composition 时不稳定 | P0 |
| M7 | 没有官方格式的插件索引产物 | 仓库无 `index.json` 生成脚本；`docs/user/guide/plugin-market.md` 定义 `format: 1` | 无法被 DSH “Discover” 直接收录 | P1 |
| M8 | locale 只有 en/zh | `locale/` 目录；官方第三方非强制，但一等包模板要求 ja/es/fr/de/ru/pt | 市场展示与多语言体验不完整；Client 字典已写 8 语言却全回退英文（`client.js:311-320`） | P2 |

### 4.2 Config / Settings

官方依据：
- `docs/user/develop/basic/config.md`：导出同名 Schemastery Schema；不要导出普通对象。
- `docs/subsystems/settings.md` 与 `@deepseek-ai/dsh-settings/README.md`：Settings 从 Schema 投影表单；`autoGenerate` 默认 true；自带页面的插件应 `configure({ auto: false }, ctx.fiber)`。
- `@deepseek-ai/dsh-config-editor/README.md`：只编辑“当前 profile 根 Include 下、唯一寻址”的条目。

| # | 差距 | 证据 | 影响 | 优先级 |
|---|---|---|---|---|
| C1 | 手写 Schemastery 垫片与官方序列化格式不同 | `lib/config-schema.js:62-115` 的 `toJSON()` 返回 `{type, meta}`；官方 `schemastery/lib/index.mjs:24-83` 返回 `{uid, refs}`，且 Schema 是可调用函数对象 | Settings 表单投影/序列化可能拿不到预期结构；现有测试只覆盖自研 `~standard` | P0（需真机验证） |
| C2 | `tiers` 子结构无 Schema 默认值 | `lib/config-schema.js:145-150`；默认链来自 `mergeTierPolicies()`（`lib/classifier.js:200-213`） | Settings 表单显示空数组，用户无法看到“生效默认值” | P1 |
| C3 | 未声明自动表单策略 | `index.js` 无 `ctx.settings.configure()` | 若 Settings 启用 auto 表单，会与自带页面重复；若未来启用，行为不确定 | P1 |
| C4 | 无 Profile 编辑器时回退 `state.json` | `index.js:536-538`；`lib/ledger.js:196-209` | 形成第二个配置事实源，与 v1.2 “Profile 单一事实源”目标冲突 | P1 |
| C5 | 配置清洗与 Schema 校验双实现且阈值不一致 | `lib/config-schema.js:265-344` vs `index.js:379-432`、`:470` | 已出现 `cooldownMs` 5000/1000、`defaultTimeoutMs` 10000/5000 漂移；保存丢 `maxRuns`/`ledgerFile` | P0 |

### 4.3 Client 插件

官方依据：
- `docs/cookbook/adding-a-tool.md:94-98`：内置 Web Client **不消费** `presentCall` / `presentResult`；卡片由 `tool.call.toolview` 插槽渲染。
- `docs/subsystems/slots.md:9,27,45-46`：`plugins.bundle.config`、`plugins.row.config`、`tool.call.toolview` 均为有效插槽；使用 `ctx.slots.inject()` 等待 owner。

| # | 差距 | 证据 | 影响 | 优先级 |
|---|---|---|---|---|
| B1 | `dsh.client.inject` 缺少 `dsh-client-ui-tool` / `dsh-client-ui-renderer` | `package.json:63-71`；`tool.call.toolview` 由 `dsh-client-ui-tool` 提供 | 卡片注册的模块到达顺序不受保证 | P0 |
| B2 | Host 侧仍定义 `presentCall` / `presentResult` | `index.js:792-805`；官方 Web 不消费 | 死代码，且让维护者误以为卡片由 Host 驱动 | P2 |
| B3 | Client 读取 `ctx.get('remote')` 但未声明依赖 | `client.js:326-353`、`:309` 仅 `inject: ['slots','locale']` | 依赖 `dsh-client-locale → api-remotes` 的传递关系，裁剪后易失效 | P2 |
| B4 | 仅给 `router_dispatch` 注册 toolview | `client.js:1233-1237` | `router_plan` / `router_status` / `router_continue` 仍为通用卡片 | P2 |
| B5 | 手写 RPC 描述符与 Host 契约靠正则校验 | `lib/typert.host.js:56-77`、`client.js:22-44`、`verify-manifest.mjs:66-72` | 新增/改名端点容易漏改；官方建议生成器产出 | P1 |

### 4.4 Tools / Jobs / Agent 生命周期

官方依据：
- `docs/cookbook/adding-a-tool.md:43-50`：`defineTool` 负责参数校验；原始 JSON-Schema 工具需自行校验；`output.schema` 必须是规范 JSON 值。
- `docs/subsystems/jobs.md`：长期任务走 `ctx.jobs.start()`，由运行时负责身份、访问、生命周期、输出环、`job_kill` 与 `job/settled` 记录。
- `docs/cookbook/adding-a-tool.md:50`：`agent.inject()` 是“下一次请求可见的持久上下文”，不是唤醒。

| # | 差距 | 证据 | 影响 | 优先级 |
|---|---|---|---|---|
| T1 | 4 个工具均用原始 JSON Schema 注册，未做统一参数校验 | `index.js:660-674`、`:751-768`、`:1150-1159`、`:1243-1260` | 非法参数只能靠执行体内零散判断；PTC 侧无类型 | P1 |
| T2 | `output.schema` 全部是 `{type:'object', additionalProperties:true}` | `index.js:675-676`、`:769-770`、`:1160-1161`、`:1261-1262` | 无规范输出契约，后续流式/卡片/PTC 都缺稳定字段 | P1 |
| T3 | 后台任务未使用官方 Job 运行时 | `lib/task-queue.js:8-200`、`index.js:482-483`、`:1073-1103` | 后台任务不可见于 Session Job 记录/UI，取消语义与生命周期由插件自行维护 | P1 |
| T4 | 完成通知使用 `followup`/`steer` 且 `source.kind='user'` | `index.js:565-584` | 消息来源被误标为用户；官方建议声明的 `MessageSourceMap` 或 Job notice | P1 |
| T5 | 子智能体 API 只在模拟上下文验证 | `test/router.test.mjs:146-230` 的 `fakeCtx`；`index.js:635-657`、`:865-881` | `startActivation`/`resolveMaxDepth`/`sendMessage` 的真实签名漂移无法提前发现 | P0（验证缺口） |

### 4.5 发布、校验与 CI

| # | 差距 | 证据 | 影响 | 优先级 |
|---|---|---|---|---|
| R1 | CI 没有真实 DSH 加载冒烟 | `.github/workflows/ci.yml:22-27` 只有 verify/test/pack | 清单、`dsh.client` 依赖边、Schema 序列化问题只能在用户机器上暴露 | P0 |
| R2 | `test:cli-smoke` 不在 CI | `.github/workflows/ci.yml`；`package.json:55` | 真实 CLI 兼容矩阵长期未闭环 | P1 |
| R3 | Release 使用长期 `NPM_TOKEN` | `.github/workflows/release.yml:23-27`；已声明 `id-token: write` | 可用 Trusted Publishing OIDC 替代长期令牌 | P2 |
| R4 | 测试集中在单文件，无覆盖率门槛 | `test/router.test.mjs`（847 行，18 项） | 解构重构缺少细粒度护栏 | P2 |

---

## 5. 分阶段解构优化与产品化方案

> 约定：每项均给出“动机 / 影响范围 / 风险 / 回滚 / 优先级”。阶段内按编号顺序执行；阶段 0 未完成前不进入结构性重构。

### 阶段 0（P0）：先修正确性，再建立真实基线

| 编号 | 改动 | 动机 | 影响范围 | 风险 | 回滚 | 优先级 |
|---|---|---|---|---|---|---|
| 0.1 | `sanitizeConfigInput()` 补齐 `maxRuns`、`ledgerFile`，并让 `saveRouterConfig()` 同步更新 `store.maxRuns`/`store.filePath`（或明确禁止运行期改路径） | 当前保存配置会静默丢字段（`index.js:420-431`、`:528-541`） | Host 配置持久化、UI 保存路径 | 低：仅补字段 | 单提交 revert；旧 Profile 仍可读 | P0 |
| 0.2 | 抽出唯一 `normalizeConfig()`，统一 Schema 与运行时的阈值（`cooldownMs`、`defaultTimeoutMs`、`maxConcurrentCli`、`maxRuns`） | 目前 5000/1000、10000/5000 漂移（`lib/config-schema.js:183-195`、`index.js:387-389`、`:470`） | Host 配置读/写/校验 | 中：改变极端值行为 | 保留旧函数的兼容包装，按开关切回 | P0 |
| 0.3 | `package.json` 增加 `@deepseek-ai/dsh-client-ui-tool` 与 `@deepseek-ai/dsh-client-ui-renderer` 到 `dsh.client.inject` | 工具卡片/插槽 owner 依赖未声明（`package.json:63-71`） | 客户端组合顺序 | 低 | 删除两个字符串即可回滚 | P0 |
| 0.4 | `engines.node` 改为 `>=24.9.0`；CI 矩阵收敛到 Node 24 | 与 DSH 实际要求一致（DSH `package.json`） | 安装兼容性、CI | 中：Node 20 用户无法安装（但本来也无法运行 DSH） | 回退字段与矩阵 | P0 |
| 0.5 | 明确 `dshhub` 定位：要么删除并改由官方 `index.json` 生成；要么在 README 标注“私有 registry 元数据，DSH 不消费” | `dshhub` 在 DSH 中无消费方 | 清单语义、`verify-manifest.mjs:30` | 低 | 保留字段、仅改文档 | P0 |
| 0.6 | 新增本地真实加载脚本 `scripts/smoke-dsh.mjs`：临时 profile 安装本包，执行 `dsh --profile <tmp> --dump-config`，断言出现 `# == dsh-agent-router` 层并打印插件行 | 补上“真实 DSH 加载”空白；官方支持 `--dump-config` | 验证流程 | 低：`dsh` 不存在时跳过 | 删除脚本即可 | P0 |
| 0.7 | 用真实 DSH 打开 Settings / 插件详情页，验证手写 Config 是否被 Settings 正确序列化；若失败，记录为阶段 2 的强制前置 | `lib/config-schema.js` 与官方 Schemastery 序列化不同 | 配置 UI | 中：可能暴露既有不兼容 | 记录问题，不改代码 | P0 |

**阶段 0 验收**
- `npm run verify && npm test` 通过。
- 新增单测覆盖：保存配置后 `maxRuns`/`ledgerFile` 不丢；非法 `cooldownMs` 在 Schema 与运行时得到一致结论。
- `dsh --profile <tmp> --dump-config` 输出包含 `agent-router` 行。
- 插件详情页保存一次配置后，Profile `cordis.patch.yml` 与 `getState().config` 完全一致。

**0.7 真实 Settings 走查结论（2026-11-29，DSH 0.2.2-rc.5）**

在临时 profile（`@deepseek-ai/dsh-base` + `dsh-web-app` + 本包 bundle）中启动真实 Web UI 验证：

- 插件列表显示「多智能体难度路由器」且已启用；配置页完整渲染 CLI 探测、调度账本、全局策略、T1–T4 路由表、试算框与最近记录，控制台无错误。
- 「恢复默认策略」正常：提示恢复成功，字段回到默认值（冷却 180s / 超时 300s / 并发 3）。
- 「保存配置」最初失败：`Configuration for "agent-router" is overridden by a home patch or command-line overlay`。根因是保存载荷带有 `ledgerFile: undefined`，configEditor 以 `isDeepStrictEqual` 比对 YAML 回读结果时不相等。已在 `saveRouterConfig()` 中剔除 `undefined` 键修复；复测保存冷却 181s 成功写入 `cordis.patch.yml`，刷新后仍为 181s，来源显示 `profile-patch`。
- 结论：手写 Config 垫片可被真实 Settings / configEditor 正常消费；2.1 采用「先兼容」策略，暂不替换为 `@deepseek-ai/schemastery`（link 安装下无法从插件 realpath 解析，且当前不需要自动表单）。

### 阶段 1（P1）：解构 Host 与 Client，建立单一事实源

| 编号 | 改动 | 动机 | 影响范围 | 风险 | 回滚 | 优先级 |
|---|---|---|---|---|---|---|
| 1.1 | 把 `index.js` 拆为组合根 + 领域模块：`lib/router/candidates.js`、`lib/router/policy.js`、`lib/config/store.js`、`lib/tools/{plan,dispatch,continue,status}.js`、`lib/rpc/service.js`；`index.js` 仅保留 `name`/`Config`/`inject`/`apply` | `install()` 超 1000 行，五种变化原因耦合（`index.js:460-1501`） | Host 全部 | 中：闭包状态迁移易漏 | 按模块分批提交；保持 `index.js` 导出面不变，测试护栏逐批验证 | P1 |
| 1.2 | 引入 `lib/defaults.js` 作为默认策略唯一来源；`classifier`、`config-schema`、`buildBaseConfig`、`sanitizeConfigInput` 全部引用它 | 默认值 5 份事实源（见 §2.4） | Host + Schema | 中：默认链行为变化 | 保留旧常量 re-export，按需切换 | P1 |
| 1.3 | 抽出 `lib/model-score.js` 供 Host 使用；Client 通过构建产物引用同一规则，删除 `client.js:355-378` | Host/Client 评分已漂移 | Host + Client | 中：需要构建链 | 保留 Client 本地函数作为 fallback，一版后删除 | P1 |
| 1.4 | 把 `client.js` 拆为 `client/` 源模块（i18n、css、summary、editor、toolview、rpc），用轻量构建产出提交的 `client.js`；`exports["./client"]` 不变 | 1195 行单文件、i18n 与 UI 混杂 | 客户端 | 中：引入 devDependency 与构建步骤 | 保留当前 `client.js` 作为构建失败回退；git revert 构建配置 | P1 |
| 1.5 | 把 `lib/cli-runners.js` 拆为 `lib/cli/{shared,discover,invoke,claude,codex,gemini,opencode}.js` | 716 行承担 4 后端 + 进程 + 解析 | CLI 执行 | 低-中：纯搬迁 | 按后端逐个迁移，保留原 barrel 导出 | P1 |
| 1.6 | 把 `lib/ledger.js` 的旧版 `state.config` 迁到 `lib/legacy-config.js`，账本只保留 runs/cooldowns/metrics | 配置与遥测职责混杂（`lib/ledger.js:196-209`） | 配置迁移、账本 | 低 | 保留旧字段读取一个版本 | P1 |

**阶段 1 验收**
- `index.js` < 120 行，所有工具行为与拆分前一致；18 个测试不改断言全部通过。
- `client.js` 由构建生成，`npm run verify` 仍能校验端点对齐。
- `git grep "DEFAULT_TIER_POLICIES"` 只出现在 `lib/defaults.js` 与其引用处。
- `git grep "scoreModel"` Host/Client 各只保留一处入口。

### 阶段 2（P1）：对齐官方能力，消除“自研平行实现”

| 编号 | 改动 | 动机 | 影响范围 | 风险 | 回滚 | 优先级 |
|---|---|---|---|---|---|---|
| 2.1 | 用 `@deepseek-ai/schemastery` 替换 `lib/config-schema.js` 的垫片；保留 `VolatileRef` 仅作为旧数据兼容层 | 官方明确要求同名 Schemastery Schema；当前 `toJSON` 形状不同（`lib/config-schema.js:92-104` vs 官方 `index.mjs:70-83`） | Config、Settings、configEditor | 高：Schema 结构变化可能影响已存配置 | 保留 `createRouterConfigSchema()` 工厂，按环境变量切回垫片；单测覆盖两种实现 | P1 |
| 2.2 | 为 `tiers.T1-T4.dsh/cli` 增加 Schema 默认值；将 `mergeTierPolicies` 降级为“用户覆盖合并” | Settings 表单需要看到生效默认值（`lib/config-schema.js:145-150`） | Config 表单、默认路由 | 中：默认值序列化后体积增大 | 保留 `mergeTierPolicies` 作为读取兜底 | P1 |
| 2.3 | 在 `apply()` 中调用 `ctx.settings.configure({ auto: false }, ctx.fiber)`（若 `settings` 存在），明确“本插件自带页面” | 官方要求自带页面插件声明策略 | Settings 页面 | 低 | 删除该调用 | P1 |
| 2.4 | 后台 CLI 任务迁移到 `ctx.jobs.start()`：`kind: 'router-cli'`，保留 `CliTaskQueue` 作为无 `jobs` 环境的 fallback | 官方 Job 运行时负责身份/取消/输出环/结算记录 | 后台调度、UI、取消 | 高：生命周期语义变化 | 特性探测 + 配置开关 `useNativeJobs`，可切回队列 | P1 |
| 2.5 | 工具参数与输出契约：为 4 个工具补显式参数校验与稳定 `output.schema`；评估改用 `defineTool` | 当前原始 JSON Schema 无统一校验，输出为开放对象（`index.js:675-676` 等） | 全部工具、PTC、卡片 | 中：输出字段变化影响调用方 | 先加校验不收紧字段；下一版再收紧 schema | P1 |
| 2.6 | Typert 契约改为生成/共享：从一份 `rpc-contract.js` 同时产出 Host 描述符与 Client 描述符，或接入官方生成器 | 双侧手写 + 正则校验（`verify-manifest.mjs:66-72`） | RPC、校验脚本 | 中：生成链复杂度 | 生成失败时回退手写文件 | P1 |
| 2.7 | 后台完成通知改为官方推荐路径：Job notice 或 `agent.inject()`，并使用已声明的消息来源 | `source.kind='user'` 误标（`index.js:565-584`） | 父会话消息 | 中：唤醒语义变化 | 保留 `notifyParentAgent` 开关 | P1 |

**阶段 2 验收**
- 真实 DSH Settings 页面能渲染 Config 表单（或明确 `auto: false` 后只显示自带页面），保存/重置无异常。
- 后台任务在 Session 中产生 `job/registered` 与 `job/settled`，取消走 `job_kill` 或插件卡片取消。
- 工具非法参数返回结构化错误；`output.schema` 与返回字段一致。
- `verify-manifest.mjs` 不再依赖正则比对端点列表。

**阶段 2 实施进度（2026-11-29）**
- 已完成：
  - 2.2 `tiers.T1-T4` 在 Schema 与 `validateRouterConfig()` 中物化默认值；用户覆盖仍按层合并（空数组可显式清空）。
  - 2.3 `apply()` 在 `ctx.settings` 可用时调用 `configure({ auto: false })`，明确本插件自带设置页。
  - 2.4 新增 `lib/job-runner.js`：优先 `ctx.jobs.start({ kind: 'router-cli', owner, toolCall, run })`，以 `useNativeJobs` 开关与 `CliTaskQueue` fallback 共存；取消走 `ctx.jobs.kill`，`agent/disposed` 清理仍按 owner 生效。
  - 2.5 四个工具的 `parameters` 提取为常量并在 `execute` 入口统一校验，非法参数抛 `ToolArgumentError`（`code: 'invalid_arguments'`、`issues[]`）；`output.schema` 增加稳定必填字段。
  - 2.6 新增 `lib/rpc-contract.js` 单源端点表：Host `TYPERT`、RPC 挂载与 Client 描述符共同消费；`build-client.mjs` 内联该表，`verify-manifest.mjs` 改为校验三方一致。
  - 2.7 后台完成通知使用 `source: { kind: 'tool', callId }` 标注真实来源，缺失 callId 时回退 `kind: 'user'`。
  - 0.7 走查中发现的保存失败已由 `saveRouterConfig()` 剔除 `undefined` 键修复，并加单测护栏。
- 待完成：2.1（暂按「先兼容」保留垫片）。

### 阶段 3（P2）：产品化、发布与可观测性

| 编号 | 改动 | 动机 | 影响范围 | 风险 | 回滚 | 优先级 |
|---|---|---|---|---|---|---|
| 3.1 | 生成官方 `index.json`（`format: 1`，含 versions/source/engines）并附 `icons/` | DSH Discover 只认官方索引（`docs/user/guide/plugin-market.md`） | 市场收录 | 低 | 保留手工索引，删除生成脚本 | P2 |
| 3.2 | 补齐 `locale/{ja,es,fr,de,ru,pt}.json`，与 en 字段对齐 | 多语言展示；当前 Client 已写 8 语言但文件缺失 | 市场展示 | 低 | 删除新增文件 | P2 |
| 3.3 | 删除 Host 侧 `presentCall`/`presentResult`，或注释“非 Web 路径” | 官方 Web 不消费（`adding-a-tool.md:96`） | 代码可读性 | 低 | 恢复代码块 | P2 |
| 3.4 | 为 `router_status` / `router_plan` 增加 toolview，或在卡片内提供“查看详情”入口 | 当前仅 dispatch 有专用卡片 | UI | 低 | 取消注册 | P2 |
| 3.5 | Release 改 Trusted Publishing OIDC，移除长期 `NPM_TOKEN` | 降低令牌泄露风险 | 发布流程 | 低 | 保留 token 作为备用 secret | P2 |
| 3.6 | 测试拆分按模块；启用 `--experimental-test-coverage` 并设门槛 | 解构后的护栏 | CI | 低 | 移除门槛 | P2 |
| 3.7 | 文档同步：修正 `IMPLEMENTATION_PLAN.md` 的“规划/已完成”与打包数字；新增“官方规范对照”章节 | 文档漂移 | 文档 | 无 | 直接回滚文档 | P2 |

**阶段 3 实施进度（2026-11-29，仅本地部分）**
- 3.1 已完成：`market/index.json`（`format: 1`）+ `market/icons/dsh-agent-router.svg`，由 `scripts/generate-market-index.mjs` 生成；本地化标题/描述取自 `locale`，保留历史版本与 `publishTimestamp`，重复生成幂等。
- 发布清单：`docs/RELEASE.md`（本地构建、索引、打包、对外发布与回滚；对外发布步骤默认暂停）。
- 版本与打包校验：`scripts/verify-release.mjs` 校验 SemVer、索引与 `package.json` 对齐、图标 ≤32 KiB、`npm pack` 文件清单/命名/体积；已接入 `npm run release:check`、`prepublishOnly` 与 CI。
- 按要求暂停：`npm publish`、市场索引上线、打 tag 等对外动作等待维护者确认。
- 未做：3.2 locale 补齐、3.3/3.4 UI 清理与增强、3.5 Trusted Publishing、3.6 覆盖率门槛、3.7 文档全面同步。

---

## 6. 阶段顺序与依赖

```text
阶段 0（正确性 + 真实加载基线）
   ├─ 0.1/0.2 配置正确性
   ├─ 0.3/0.4/0.5 清单合规
   └─ 0.6/0.7 真实 DSH 冒烟与 Settings 验证
            │
            ▼
阶段 1（解构，行为不变）
   ├─ 1.2/1.3 单一事实源（先于 1.1，避免搬迁时继续漂移）
   ├─ 1.1 Host 拆分
   ├─ 1.5 CLI 拆分
   └─ 1.4 Client 拆分（依赖 1.3 的共享评分产物）
            │
            ▼
阶段 2（官方能力对齐）
   ├─ 2.1/2.2/2.3 Schema 与 Settings
   ├─ 2.4/2.7 Job 运行时与通知
   ├─ 2.5 工具契约
   └─ 2.6 Typert 契约生成
            │
            ▼
阶段 3（产品化）
   ├─ 3.1/3.2 市场索引与 locale
   ├─ 3.3/3.4 UI 清理与增强
   └─ 3.5/3.6/3.7 发布与工程质量
```

**依赖说明**
- 1.2/1.3 必须先于 1.1/1.4：否则拆分过程会继续复制默认值与评分。
- 2.1 必须先于 2.2/2.3：Settings 行为依赖 Schema 形状。
- 2.4 必须先于 2.7：通知语义应由 Job 生命周期决定。
- 0.7 的真实 Settings 结论决定 2.1 是“替换”还是“先兼容再替换”。

---

## 7. 验收命令清单

```bash
# 阶段 0 起每阶段必跑
npm run verify
npm test

# 打包与清单
npm pack --dry-run --json

# 真实 DSH 加载（新增脚本后）
node scripts/smoke-dsh.mjs

# 发布前
npm run prepublishOnly
```

**通过标准**
- `verify` 无警告，`test` 全绿。
- `smoke-dsh` 输出的配置层包含 `# == dsh-agent-router`，且插件行 `id: agent-router`、`name: dsh-agent-router` 可解析。
- Profile 保存后 `cordis.patch.yml` 的 `agent-router.config` 与 `getState().config` 深度相等。
- 后台任务完成/取消后，账本、Job 记录、UI 卡片三处状态一致。

---

## 8. 附录：关键证据索引

| 主题 | 文件:行号 |
|---|---|
| 缺少 `name` 导出 | `index.js:59-65`、`index.js:375-377` |
| 配置丢字段 | `index.js:420-431`、`index.js:528-541` |
| 阈值漂移 | `lib/config-schema.js:183-195`、`index.js:387-389`、`index.js:470`、`index.js:766` |
| 手写 Schema 序列化 | `lib/config-schema.js:62-115`、`lib/config-schema.js:346-352` |
| 官方 Schemastery 形状 | `@deepseek-ai/schemastery/lib/index.mjs:24-83` |
| 默认值重复 | `lib/classifier.js:14-92`、`lib/config-schema.js:152-203`、`index.js:462-473`、`client.js:355-378` |
| 评分重复 | `lib/classifier.js:232-259`、`client.js:355-378` |
| 自研队列 | `lib/task-queue.js:8-200`、`index.js:482-483`、`index.js:1051-1115` |
| 通知来源误标 | `index.js:565-584` |
| 客户端依赖边 | `package.json:63-71`、`client.js:1220-1247` |
| 手写 RPC 双侧 | `lib/typert.host.js:56-77`、`client.js:22-44`、`scripts/verify-manifest.mjs:66-72` |
| `presentCall` 死代码 | `index.js:792-805`、官方 `docs/cookbook/adding-a-tool.md:96` |
| CI 缺口 | `.github/workflows/ci.yml:22-27`、`package.json:55` |
| 文档漂移 | `docs/IMPLEMENTATION_PLAN.md:50`、`:91` |
| 模拟 Host 测试 | `test/router.test.mjs:146-230` |

---

## 9. 本轮不做的事（明确边界）

- 不修改 `index.js`、`client.js`、`lib/*`、`package.json`、CI 与测试。
- 不调整 Profile `cordis.patch.yml`，不重启 DSH，不改变当前运行配置。
- 不删除 `dshhub` 字段；仅建议在阶段 0 明确其非官方定位。
- 不在本轮引入构建链或新依赖；阶段 1 的构建方案需另行确认。
