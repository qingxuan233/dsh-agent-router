# 边界与共存约定（Boundaries）

本文件说明 `dsh-agent-router` 明确负责什么、不负责什么，以及为与其他 DSH 插件共存而遵守的硬约定。合并清单中未采纳或应拆为独立插件的项目也在此留档，避免后续重复讨论。

## 1. 与其他插件共存

- **命名空间**：工具名固定为 `router_plan` / `router_dispatch` / `router_continue` / `router_status`；RPC 服务键为 `dsh-agent-router`；配置键都挂在插件自身的 `config` 下。不会注册或改写其他插件的工具、RPC 或配置项。
- **不篡改全局内容**：不覆盖用户的 `systemPrompt` 全文，只追加一个自有 section；不改写其他插件的 section、工具定义或代理人格。
- **存储独立**：账本默认写入 `~/.dsh/agent-router/state.json`（可用 `DSH_AGENT_ROUTER_DIR` / `ledgerFile` 覆盖），不读写其他插件的状态目录。
- **挂载幂等**：`profile-maintenance.mjs check` 只读；`repair` 先备份到 `$DSH_HOME/backups/agent-router-mount-<时间戳>/`，只移除本插件的手写 `- insert:` 块，不动 profile 中与本插件无关的依赖或配置。
- **降级而非假装**：宿主 API 不可用时（例如 per-child `toolFilter`、`ctx.jobs`、`ctx.llm`）明确返回降级状态或诊断警告，不伪装成功。典型例子是 `toolPolicies`：声明会被记录与校验，但当前宿主无法执行时返回 `enforced: false` 并说明原因。
- **可选集成**：与 `dsh-cost-meter`、`dsh-context` 只做只读探测；未安装时行为完全一致。分级用量统计只汇总本插件自己派发的运行，不与其他插件的统计重复计数。

## 2. 本轮明确不采纳

| 项目 | 原因 |
|---|---|
| OAuth 账号池 | 涉及凭据托管与账号切换安全边界，应由专门的凭据管理插件负责；本插件只探测本机已登录的 CLI。 |
| 预设级默认模型播种 | 自动写入 DSH Agent Preset 会改动用户全局代理配置，违反“不篡改他人配置”的约束；保持只读推荐。 |
| 完整治理体系（策略中心、审计台、集中配额） | 超出单插件职责，且需要宿主级权限；本插件只提供路由、降级、账本与诊断。 |

## 3. 应拆为独立插件的方向

| 方向 | 边界说明 |
|---|---|
| 团队编排（队长/成员、任务 DAG、成员邮箱） | 需要独立的任务图、消息与成员生命周期模型；与本插件的“按难度选路”正交。可作为独立插件消费本插件的 `router_dispatch`。 |
| 专业 Agent 目录（按领域预置人格与工具面） | 应通过 DSH Agent Preset 分发；本插件只负责选择与派发，不维护人格库。 |
| React/TS 客户端 | 本插件客户端保持零构建、原生 JS，以便在任何 DSH Web 构建中直接加载；引入 React/TS 工具链会破坏零运行时依赖与可审计性。 |

## 4. 分层与可回滚

- 层次：`index.js`（入口）→ `lib/plugin.js`（装配）→ `lib/router/*`（路由/工具/RPC/策略）→ `lib/cli/*`（CLI 适配）→ 纯数据模块（`tier-presets`、`defaults`、`config-*`）。
- 配置向后兼容：`configVersion = 2`，v1 在内存中迁移且不回写 YAML；未知字段保留，避免新版本配置被旧版静默降级。
- 每项能力可单独回滚：关闭 `rankingStrategy` 回到 `healthy`、清空 `cliSandboxArgs`、移除 `toolPolicies` 即可恢复旧行为；账本损坏会被隔离为 `state.json.corrupt-<时间戳>`，不会阻塞启动。
