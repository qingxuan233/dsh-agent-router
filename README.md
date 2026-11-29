# dsh-agent-router

中文 | [English](README.en.md)

一个零外部依赖的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件包：把**本机多 Agent 协同**（DSH 原生子智能体 + 本机 `claude` / `codex` / `gemini` / `opencode` CLI）与**按任务难度自动模型路由（T1–T4）**整合到同一套工作流里，并支持在 **DSH 插件详情页直接可视化配置与热生效**。

---

## 核心能力

- **四档难度路由（T1–T4）**：
  - **T1（轻量检索/摘要）**：文件扫描、日志摘要、格式转换 → 优先派给低成本 Flash 模型（如 `deepseek-v4.1-flash-eco`、`glm-5.3-flash`、`mimo-v2.6-flash` 或 `gemini flash`）。
  - **T2（标准编码/单测）**：明确模块开发、常规 Bug 修复、单元测试 → 派给编码特化模型或 `codex` / `opencode`。
  - **T3（困难架构/复杂排错）**：跨模块重构、复杂算法、深水区排查 → 派给旗舰推理模型（如 `gemini-4-hydrogen-high`、`deepseek-v4-pro`）或 `claude opus`。
  - **T4（异构交叉审查/验收）**：代码审查、安全审计 → 默认切到不同模型家族的外部 CLI（`claude plan` / `codex read-only` / `gemini pro`）做独立验收。
- **插件详情页可视化配置（保存即热生效）**：
  - 在 DSH **插件 → 已安装 → dsh-agent-router 详情页** 顶部直接管理全局策略与 T1–T4 各档优先级链；
  - 自动拉取 DSH `ctx.llm` 目录与本机 `claude` / `codex` / `gemini` / `opencode` 配置文件中的可用模型供下拉选择，无需手写 YAML。
- **CLI 模型真实传参 + Windows 包装器直解**：
  - 支持给 `claude`（`--model` / `--effort`）、`codex`（`-m` / `-c model_provider` / `-c model_reasoning_effort`）、`gemini`（`-m` / `--skip-trust`）、`opencode`（`-m provider/model` / `--variant`）精确下发路由指定的模型；
  - 在 Windows 下直接解析 npm `.cmd` 包装器到底层 `.exe` 或 `node <script>`，避免长 Prompt、换行和中文经过 `cmd.exe` 时被截断或乱码。
- **健康冷却降级 + 失败自动升阶**：
  - 路由失败自动进入指数退避冷却，顺延切换同档下一个健康候选；
  - 同档候选全部失败且开启 `auto_escalate` 时，自动从 `T1 → T2` 或 `T2 → T3` 升阶重试。
- **跨后端会话续接（`router_continue`）**：
  - 持久化每个任务的 `runId`、DSH 子会话 ID 与 CLI 的 `session_id` / `thread_id`，支持随时对同一上下文追问纠偏。
- **并发写保护与 Git Worktree 隔离**：
  - 显式设置 `use_worktree: true`，或在同目录已有进行中的 CLI 写任务且位于 Git 仓库时自动开启临时 Worktree 分支隔离，结束后返回 `git diff --stat` 供主脑审查合入。
- **生态联动（`dsh-cost-meter` + `dsh-context`）**：
  - 若本机已安装 `dsh-cost-meter`，自动读取预算水位与 DeepSeek 峰谷 2× 计费状态：预算接近上限或超限时优先切换低成本/本地 CLI 路由，并支持开启峰时自动避让；插件详情页也会同步展示今日费用、预算进度与峰谷状态。
  - 联动主会话上下文占用率：当主窗口占用 ≥ 65% 时自动给出卸载提示，引导将重型探索/编码任务派给独立上下文的子智能体或 CLI，保护主对话不触发过早压缩；DSH 原生子智能体也自动出现在 `dsh-context` 的 Fleet 网络视图中。
- **Profile 原生配置 + 异步 CLI 队列 + Worktree 闭环（v1.3.0+）**：
  - 原生导出标准 `Config` Schema（`status: "schema"`），配置优先通过 DSH `configEditor` 同步至 Profile `cordis.patch.yml`，并支持从旧版 `state.json` 一键迁移。
  - `router_dispatch` 支持 `background: true` 走有界并发异步队列，结束后自动唤醒主对话；提供 `router_dispatch` 自定义工具卡片、`inspect_worktree_diff` 冲突预检、`merge_worktree` 一键安全合入与 EWMA 自适应排序。

---

## 提供工具

| 工具 | 说明 |
|---|---|
| `router_plan` | 预览任务自动定级结果（T1–T4）、置信度、健康候选链与 EWMA/预算调优说明，不实际执行。 |
| `router_dispatch` | 按难度路由并执行任务，支持自动降级、失败升阶、`background: true` 异步队列、会话保存与 Worktree 隔离。 |
| `router_continue` | 按 `run_id` 续接已有的 DSH 子智能体或本地 CLI 会话。 |
| `router_status` | 查看 CLI/配置/队列状态、活跃后台任务（`active_jobs`/`cancel_run`）、Worktree 审查与合入（`inspect_worktree_diff`/`merge_worktree`/`cleanup_worktree`/`prune_worktrees`）。 |

> 完整架构设计与后续接力计划见 [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md)。

---

## 安装与升级注意事项

通过 DSH 界面 **插件 → 添加插件 → 安装第三方插件** 填入 Git 地址或本地路径：

```bash
# 从 GitHub 安装
dsh plugin --profile desktop add git+https://github.com/qingxuan233/dsh-agent-router.git

# 或本地软链开发安装
dsh plugin --profile desktop add link:/path/to/dsh-agent-router
```

> **重要提示**：如果此前曾安装过不带界面或从另一目录切换路径安装，DSH 会缓存插件清单（`dsh.client` 与 `./typert`）。**安装或切换来源后请彻底重启一次 DSH**，随后打开 **插件 → 已安装 → dsh-agent-router** 即可在描述下方看到配置面板。
>
> **关于清单字段**：`package.json` 中的 `dshhub` 是本仓库私有 registry 元数据，DSH 本身不消费该字段；DSH 官方插件市场使用独立的 `index.json`（`format: 1`）。`npm run verify` 对 `dshhub` 的检查仅用于本仓库内部一致性。
>
> **运行环境**：与 DSH 一致，要求 Node.js `>=24.9.0`。

---

## 使用与配置说明

### 1. 插件详情页可视化维护（推荐）

打开 **插件 → 已安装 → dsh-agent-router**（或点击组件行 `agent-router` 的配置入口），即可维护：
- **本机 CLI 状态与默认模型**：显示已探测的 `claude` / `codex` / `gemini` / `opencode` 及各自配置文件中的默认模型。
- **全局策略**：默认执行端倾向、失败自动升阶开关、冷却时长与 CLI 超时。
- **T1–T4 路由表**：切换档位标签页，对 DSH 模型链与本地 CLI 链上移/下移调序、删除或从下拉框新增具体模型。未给 CLI 指定 `model` 时，列表会标注其将继承的 CLI 默认模型。
- **配置存储与热生效**：点击「保存配置」后立即写入 `~/.dsh/agent-router/state.json` 并热更新，**无需重启 DSH**。

### 2. 通过 profile `cordis.patch.yml` 预置（可选）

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
          - { provider: deepseek-account, model: deepseek-chat }
      T3:
        cli:
          - { backend: claude, model: opus, effort: high }
```

> 若希望 DSH 原生 `subagent` 切换到多档模型，请确保同时在 profile 的 `subagent-model-selection-settings` 中把对应模型加入 `allowedModels`。

---

## 验证测试

```bash
node --test --test-isolation=none test/router.test.mjs

# 真实 DSH 加载冒烟（未安装 dsh 时自动跳过）
npm run smoke:dsh
```

## 许可证

MIT
