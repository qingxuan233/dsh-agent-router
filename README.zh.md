# dsh-agent-router

[English](README.md) | 中文

一个零外部依赖的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件包：把**本机多 Agent 协同**（DSH 原生子智能体 + 本机 `claude` / `codex` / `gemini` / `opencode` CLI）与**按任务难度自动模型路由（T1–T4）**统一到一套工作流里。

## 核心能力

- **四档难度路由（T1–T4）**：
  - **T1（轻量检索/摘要）**：文件扫描、日志摘要、格式转换 → 优先派给低成本 Flash 模型（如 `deepseek-v4.1-flash-eco`、`glm-5.3-flash`、`gemini flash`）。
  - **T2（标准编码/单测）**：明确模块开发、常规 Bug 修复、单元测试 → 派给编码特化模型或 `codex` / `opencode`。
  - **T3（困难架构/疑难排错）**：跨模块重构、复杂算法、深水区排查 → 派给旗舰推理模型或 `claude opus`。
  - **T4（异构交叉审查/验收）**：代码审查、安全审计 → 默认切到与执行者不同家族的异构模型，并以只读/plan 模式验收。
- **DSH 原生 + 本机 CLI 统一编排**：
  - 派给 DSH 原生子智能体时，自动校验实时 `ctx.llm` 目录与当前会话的 `subagent/model-selection-policy` 授权白名单。
  - 派给本机 CLI 时，在 Windows 下自动解析 npm `.cmd` 包装器直调底层 `.exe` 或 `node <script>`，避免长 Prompt、换行和中文在 `cmd.exe` 下被截断或乱码，并处理 `gemini` 的 `GEMINI_CLI_NO_RELAUNCH=1`。
- **健康冷却降级 + 失败自动升阶**：
  - 单路由报错或超时自动进入指数退避冷却，顺延切换同档下一健康候选；
  - 同档全部失败且开启 `auto_escalate` 时，自动从 `T1 → T2` 或 `T2 → T3` 升阶重试。
- **跨后端会话续接（`router_continue`）**：
  - 自动持久化每个任务的 `runId`、DSH 子会话 id 以及 CLI 的 `session_id` / `thread_id`，支持随时对同一上下文追问纠偏，无需重头再来。
- **可选 Git Worktree 写隔离**：
  - 并发改代码时设置 `use_worktree: true`，自动在系统临时目录开出独立分支工作树，跑完直接返回 `git diff --stat` 供主脑审查合入。

## 提供工具

| 工具 | 说明 |
|---|---|
| `router_plan` | 预览任务自动定级结果（T1–T4）与当前健康候选链，不实际执行。 |
| `router_dispatch` | 按难度路由并执行任务，支持自动降级、失败升阶、会话保存与可选 Worktree 隔离。 |
| `router_continue` | 按 `run_id` 续接已有的 DSH 子智能体或本地 CLI 会话。 |
| `router_status` | 查看本机 CLI 探测状态、熔断冷却列表、调度账本统计或清理 Worktree。 |

## 安装

通过 DSH CLI 以 `link:` 软链方式安装到桌面端或 Web 端 profile：

```bash
dsh plugin --profile desktop add link:D:/69559/Documents/deepseek-harness/default-workspace/dsh-agent-router
```

或者在 DSH 界面 **插件 → 添加插件 → 本地目录** 中选择 `dsh-agent-router` 目录，随后重启 DSH 生效。

## 在 DSH 插件详情页可视化配置（推荐）

打开 DSH 侧栏 **插件 → 已安装 → dsh-agent-router**（插件详情页），即可直接可视化维护路由：

- **T1–T4 难度路由表编辑**：切换 T1/T2/T3/T4 标签页，对 DSH 原生模型链与本地 CLI 链进行**上移/下移调整优先级、删除或新增**；
- **实时模型目录联动**：自动拉取当前 DSH `ctx.llm` 已注册的提供方、模型与推理档位供下拉选择；
- **全局策略与熔断管理**：切换默认执行端倾向、失败自动升阶开关、冷却/超时时长，并支持一键清除冷却状态；
- **即时生效**：点击「保存配置」写入 `~/.dsh/agent-router/state.json` 并热更新，**无需重启 DSH**，也可随时一键「恢复默认策略」。

## 通过 profile 配置文件覆盖（可选）

也可以在 profile 的 `cordis.patch.yml` 中预置默认覆盖项：

```yaml
- id: agent-router
  config:
    cooldownMs: 180000
    defaultTimeoutMs: 300000
    autoEscalate: true
    preferBackend: auto   # auto | dsh | cli | claude | codex | gemini | opencode
    tiers:
      T1:
        preferBackend: dsh
        dsh:
          - { provider: open-design, model: deepseek-v4.1-flash-eco, reasoningEffort: low }
      T3:
        cli:
          - { backend: claude, model: opus, effort: high }
```

## 验证测试

```bash
node --test test/router.test.mjs
```

## 许可证

MIT
