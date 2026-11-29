<div align="center">

# dsh-agent-router

**按任务难度把工作分给对的模型：DSH 原生子智能体 + 本机 Agent CLI 的统一路由器**

[![CI](https://github.com/qingxuan233/dsh-agent-router/actions/workflows/ci.yml/badge.svg)](https://github.com/qingxuan233/dsh-agent-router/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D24.9.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.x-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)
[![dependencies](https://img.shields.io/badge/runtime%20dependencies-0-0ea5e9)](#开发与验证)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

中文 | [English](README.en.md)

</div>

`dsh-agent-router` 是一个零运行时依赖的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件：先按可配置难度档位（默认 T1–T4）判断任务难度，再把任务路由到 **DSH 原生子智能体**或本机 **Claude Code / Codex / Gemini / OpenCode / Antigravity** CLI；带健康冷却、失败升阶、会话续接、Git Worktree 隔离，并在插件详情页可视化配置、保存即生效。

> 一句话：**轻任务别用重模型，重任务别用小模型；本机 CLI 与 DSH 模型统一排队。**

---

## 为什么需要它

- **成本与延迟**：搜索、摘要、改文档不需要旗舰模型；跨模块重构和审查也不该交给最便宜的模型。
- **能力边界**：DSH 原生子智能体与外部 CLI 各有长短，手动切换容易中断上下文、丢失会话。
- **可控性**：路由失败要能自动降级/升阶，连续失败要能熔断，长任务要能后台跑、可取消、可续接。
- **可视化**：不用手写 YAML，在插件详情页直接调整每档模型链并热保存。

---

## 核心能力

| 能力 | 说明 |
|---|---|
| **可配置难度档位（默认 T1–T4）** | 默认轻量检索 / 标准编码 / 困难架构 / 异构审查四档；可套用四档/三档/两档模板，也可增删档位并自定义名称、说明、分数区间、路由链与升阶目标。 |
| **双执行端统一调度** | DSH 原生模型与 `claude` / `codex` / `gemini` / `opencode` / `antigravity`（`agy`）CLI 共用一条候选链，按优先级与健康度依次尝试。 |
| **CLI 自适应选择** | `cliSelection: adaptive` 时自动补充本机已安装的 CLI，仅对自动追加的候选做 EWMA 微调；显式配置链始终自上而下依次尝试。 |
| **可选本地模型** | `allowLocalModels: true` 后，才把 DSH 中已注册的本地/自托管 Provider（Ollama、LM Studio、vLLM 等）纳入候选；默认完全关闭。 |
| **健康冷却 + 失败升阶** | 失败进入指数退避冷却并顺延下一候选；同档全失败且开启 `autoEscalate` 时按配置的下一普通档升阶（默认 T1→T2→T3）。 |
| **后台异步队列** | `background: true` 走有界并发队列（优先 DSH 原生 `ctx.jobs`），完成后唤醒主对话，支持取消与查看进度。 |
| **会话续接** | 持久化 `runId`、DSH 子会话 ID 与 CLI `session_id` / `thread_id`，随时对同一上下文追问。 |
| **Worktree 隔离与合入** | 并发写同一 Git 仓库时自动创建临时 Worktree；支持 `inspect_worktree_diff` / `merge_worktree` / `cleanup_worktree`。 |
| **生态联动** | 可选读取 `dsh-cost-meter` 预算与峰谷状态、`dsh-context` 主上下文占用，预算紧张时优先低价/本地 CLI。 |
| **可视化配置 + 环境诊断** | 插件详情页管理全局策略、档位布局与各档路由链，一键运行诊断检查 catalog、子智能体模型开关、CLI、本地模型与后台队列。 |

---

## 提供工具

| 工具 | 用途 |
|---|---|
| `router_plan` | 只做定级与候选预演（含置信度、阻塞原因、冷却、EWMA/预算提示），不执行任务。 |
| `router_dispatch` | 按难度路由并执行任务；支持降级、升阶、后台队列、会话保存与 Worktree 隔离。 |
| `router_continue` | 用 `run_id` 或子智能体名续接 DSH 子会话 / CLI 会话。 |
| `router_status` | 查看概览、运行记录、配置、后台任务、Worktree 操作；新增 `action: "doctor"` 环境诊断。 |

---

## 快速开始

```bash
# 从 GitHub 安装
dsh plugin --profile desktop add git+https://github.com/qingxuan233/dsh-agent-router.git

# 或本地开发软链
dsh plugin --profile desktop add link:/path/to/dsh-agent-router
```

> 上面的 CLI 只写入依赖，不会登记 `dsh.profile.bundles`。要形成标准 bundle 挂载，请使用下文「安装方式与重复挂载自检」中的 `npm run profile:install`，或直接从 DSH 插件页安装。

1. 安装或切换来源后 **完整重启一次 DSH**（客户端 bundle 与 Typert RPC 清单会被缓存）。
2. 打开 **插件 → 已安装 → dsh-agent-router**，选择档位方案，并按任务难度维护每一档的模型链。
3. 点击 **保存配置**，立即热生效；无需重启。
4. 不确定环境是否就绪时，点 **运行诊断**（或在对话中调用 `router_status` 的 `doctor`）。

> 运行环境：Node.js `>= 24.9.0`，DSH `>= 0.2.2-rc.1 < 0.3.0-0`。

---

## 安装方式与重复挂载自检

本插件必须通过 **标准 bundle 安装**：依赖写入 profile 的 `package.json`，并列入 `dsh.profile.bundles`，由 DSH 自动应用包内 `cordis.patch.yml`。

- **不要**把本包 `cordis.patch.yml` 里的 `- insert:` 块复制到 profile（或 home 级）`cordis.patch.yml`。手工挂载会让 DSH 卸载时提示“其他配置仍在使用这个组合包的组件”。
- 检测到 `manual` / `duplicate` 挂载时：插件详情页会在档位编辑器上方显示警告，启动日志会输出 profile 路径，`router_status` 的 `doctor` 会新增 `mount` 检查项。
- 修复：在 profile 目录执行 `node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs repair`（仓库开发者可用 `npm run profile:repair`）。修复会先把将修改的文件备份到 `$DSH_HOME/backups/agent-router-mount-<时间戳>/`，再移除手工 `- insert:` 块并补全 bundle 注册，完成后需**完整重启 DSH**。
- 只读检查：仓库根执行 `npm run profile:check`；已安装用户执行 `node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs check`。卸载前必须没有手工挂载；`profile-maintenance.mjs uninstall` 检测到时会拒绝执行并提示先修复。
- 新装或修复注册：在仓库根执行 `npm run profile:install -- --profile desktop --spec "github:qingxuan233/dsh-agent-router#main"`。该命令会执行 `pnpm add` 并写入 `dsh.profile.bundles`，等价于 DSH 插件页的标准 bundle 安装。
- 注意：`dsh plugin --profile desktop add ...` 只写入依赖，**不会**登记 `dsh.profile.bundles`；单用它在当前 DSH 版本下不会形成标准 bundle 挂载。

### 离线安装（无外网或内网机器）

```bash
# 1. 在可联网的机器上打包（产物包含运行所需全部文件，插件没有运行时依赖）
npm pack

# 2. 把 dsh-agent-router-<version>.tgz 复制到目标机器，再安装
dsh plugin --profile desktop add file:/absolute/path/dsh-agent-router-<version>.tgz

# 3. 登记标准 bundle（等价于从插件页安装）
node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs install --profile desktop --spec "file:/absolute/path/dsh-agent-router-<version>.tgz"
```

目标机器仍需已安装 Node.js `>= 24.9.0` 与兼容的 DSH。请使用 `file:` 而不是 `link:`，`link:` 只适用于本机开发。

### 让 AI 助手代装

需要把安装交给能执行命令的 AI 助手时，把下面整段贴给它，并替换其中的路径与 profile 名：

```text
请在 DSH profile "desktop" 中安装 dsh-agent-router，遵守以下约束：
1. 先确认 DSH 已完全退出，并备份 profile 的 package.json 与 cordis.patch.yml。
2. 使用标准 bundle 安装，不要手工粘贴 `- insert:` 块，也不要改 profile 中与本插件无关的依赖或配置。
3. 执行：node <仓库绝对路径>/scripts/profile-maintenance.mjs install --profile desktop --spec "file:<tarball 绝对路径>"
4. 安装后执行 node <仓库绝对路径>/scripts/profile-maintenance.mjs check，确认 state=ok、bundleRegistered=true 且没有 manual inserts。
5. 报告改动过的文件与备份位置；不要读取或输出任何 token。
```

---

## 配置

### 全局字段

| 字段 | 默认 | 说明 |
|---|---|---|
| `preferBackend` | `auto` | 全局执行端倾向：`auto` / `dsh` / `cli` / 具体 CLI 名。 |
| `autoEscalate` | `true` | 同档候选全部失败时是否自动升阶。 |
| `budgetGuard` | `true` | 联动 `dsh-cost-meter`，预算接近上限时优先低价/本地路由。 |
| `peakAvoidance` | `false` | DeepSeek 2× 峰时优先非 DeepSeek / 本地 CLI。 |
| `adaptiveRanking` | `true` | 用历史 EWMA 延迟与成功率微调候选顺序。 |
| `cliSelection` | `static` | `static` 严格按配置链；`adaptive` 自动补充已安装 CLI，仅对自动追加项按历史排序。 |
| `rankingStrategy` | `healthy` | DSH 候选排序：`healthy`（EWMA 健康度）、`usage-lowest`（历史使用最少优先）、`round-robin`（每次派发轮换）。显式 CLI 链顺序始终不变。 |
| `cliSandboxArgs` | `{}` | 按 CLI 后端与平台追加沙箱参数，如 `{ codex: { win32: ["--sandbox", "workspace-write"] } }`。只匹配指定后端与当前平台，最多 8 项、每项 200 字符。 |
| `allowLocalModels` | `false` | 是否把本地/自托管 DSH 模型纳入候选。 |
| `localProviders` | `[]` | 明确视为本地模型的 Provider ID；留空则按 ID/名称/baseURL 自动识别。 |
| `defaultBackground` | `false` | 外部 CLI 是否默认后台异步执行。 |
| `useNativeJobs` | `true` | 后台任务优先使用 DSH `ctx.jobs`，不可用时回退内置队列。 |
| `maxConcurrentCli` | `3` | 后台 CLI 最大并发数。 |
| `cooldownMs` | `180000` | 路由失败后的基础冷却时长（指数退避）。 |
| `defaultTimeoutMs` | `300000` | CLI 默认超时。 |
| `maxRuns` | `200` | 调度账本保留的最近运行记录数。 |
| `ledgerFile` | `~/.dsh/agent-router/state.json` | 自定义账本路径。 |
| `tierLayout` | `default` | `default` 表示按 id 合并内置档位；`custom` 表示 `tiers` 为权威集合（删除的档位不会复活）。UI 保存时写入 `custom`。 |
| `tiers.<id>` | 内置 | 每档包含 `name` / `description` / `role`（`normal` 或 `review`）/ `minScore` / `maxScore` / `preferBackend` / `escalateTo` / `dsh[]` / `cli[]`；id 由字母开头，可含数字、`-`、`_`。可选 `toolPolicies`（见下文）。 |

### 声明式 `toolPolicies` 与降级

档位可声明子代理可用的工具范围：

```yaml
T4:
  toolPolicies:
    allow: [read, grep, glob]
    deny: [bash, write, edit]
```

当前 DSH 的 subagent API 明确拒绝 per-child `toolFilter`/`persona`，只允许通过 Agent Preset 控制。因此本插件会**记录并校验**声明，但在无法执行时如实降级：`router_plan` / `router_dispatch` 的 `toolPolicy` 返回 `{ declared: true, enforced: false, reason }`，`router_status` 的 `doctor` 给出 `tool-policies` 警告。不会假装策略已生效。需要强制限制时，请在 DSH 中创建 Agent Preset 并用 `agentPreset` 选择。

### 分级用量统计（CSV）

`router_status` 新增 `usage` 动作，只统计本插件账本中自己派发的运行，不会与 `dsh-cost-meter` 的全局统计重复计数：

```json
{ "action": "usage", "format": "csv" }
```

返回按档位聚合的运行数、成功/失败/取消、时长、成本与 token（input/output/cached/reasoning），并附 `total` 行。`format` 省略时返回 JSON。

### 宿主兼容矩阵

`compatibility.json` 是宿主版本支持矩阵的唯一来源，驱动 CI 的 Loader 多基线任务、`doctor` 与下表：

| 宿主版本 | 轨道 | 平台 | 说明 |
|---|---|---|---|
| `0.2.2-rc.5` | recommended | win32 / darwin / linux | 主 CI 基线：打包产物经真实 Loader 激活。 |
| `0.2.2-rc.1` | legacy | win32 / darwin / linux | `engines.dsh` 的最低版本；新特性可能要求 rc.5+。 |

`npm run doctor:install` 与 `router_status` 的 `doctor` 都会读取该文件并报告推荐宿主。

### Profile 预置示例

```yaml
- id: agent-router
  config:
    preferBackend: auto
    autoEscalate: true
    cliSelection: adaptive
    allowLocalModels: false   # 需要本地模型时再打开
    tiers:
      T1:
        preferBackend: dsh
        dsh:
          - { provider: deepseek-account, model: deepseek-chat }
      T3:
        preferBackend: auto
        cli:
          - { backend: claude, model: opus, effort: high }
```

### 启用本地模型（可选）

```yaml
- id: agent-router
  config:
    allowLocalModels: true
    localProviders: []        # 留空自动识别 ollama / lmstudio / vllm 等
    tiers:
      T1:
        preferBackend: dsh
        dsh:
          - { provider: ollama, model: qwen2.5-coder }
```

前提：该本地 Provider 必须**已经注册在 DSH `ctx.llm`**，并能列出模型；插件不负责启动模型服务、不代理请求、不保存任何凭据。

---

## 档位模型（默认 T1–T4，可配置）

不修改配置时仍是原来的四档：

| 档位 | 角色 | 分数区间 | 典型任务 | 默认策略 |
|---|---|---|---|---|
| **T1 轻量检索** | normal | 0 – 1.5 | 搜索、文件扫描、日志摘要、格式转换、简单问答 | 低成本 Flash / eco 模型优先，其次快速 CLI。 |
| **T2 标准开发** | normal | 1.5 – 3 | 明确模块开发、常规 Bug、单测、脚本 | 编码特化模型或 `codex` / `opencode` / `antigravity`。 |
| **T3 复杂攻坚** | normal | 3 – 无上限 | 跨模块重构、复杂算法、深水区排错 | 旗舰推理模型或 `claude opus`，DSH 与 CLI 均衡。 |
| **T4 审查验收** | review | 不参与分数映射 | 代码审查、安全审计、交叉验收 | 默认异构模型家族的只读/计划模式 CLI，避免自审自。 |

定级依据包括 review/code/research 意图、复杂工程关键词、任务长度、清单条目数与引用文件数；会忽略否定词后的复杂信号和代码块/日志中的关键词，按领域使用不同权重。审查意图仅在任务不含写操作动词（如 fix / implement / update / 删除）时生效，例如「修复 review 里发现的问题」会按普通编码任务处理；需要只读审查时请显式指定审查档或把请求写成纯审查。置信度较低、接近下一普通档边界且多个复杂度信号一致时会升到下一档（默认仍是 T2→T3）；输出含 `tier`、`tierName`、`confidence`、`confidenceScore` 与可解释的 `signals`/`reasons`。

### 档位模板

插件详情页顶部提供三种一键方案，只调整档位布局与分数区间，同 id 档位保留原有模型链：

| 方案 | 档位 | 适用场景 |
|---|---|---|
| **默认四档** | T1(0–1.5) / T2(1.5–3) / T3(3–∞) / T4(review) | 与旧版行为完全一致，推荐大多数用户。 |
| **精简三档** | T1(0–2) / T2(2–∞) / T4(review) | 不想维护中间档，但需要独立审查档。 |
| **极速两档** | T1(0–2.5) / T3(2.5–∞) | 只分“快速/深度”；审查意图自动回退到最高普通档。 |

### 新增与删除档位

- **新增**：输入档位名称并选择模板（空白普通档 / 轻量 / 标准 / 困难 / 审查档），插件自动生成 id 和分数区间；新增在末尾时会自动收窄上一档的无上限区间。
- **删除**：删除前需要确认；至少保留一个普通档；指向被删档位的 `escalateTo` 会自动改到被删档位的升阶目标或下一普通档。
- **审查档**：`role: review`，不参与分数映射，仅承接 review/audit 意图；存在多个审查档时，由 id 排序最靠前的一个承接审查意图（其余仍可通过显式档位或升阶目标使用）；没有审查档时审查任务回退到最高普通档。
- **升阶目标**：下拉框显示档位名称；普通档可指向任意其他档位，审查档默认不升阶。

### 分数区间（进阶设置）

- 普通档使用 `[minScore, maxScore)`；`maxScore` 留空表示无上限。
- 分数区间默认收在“进阶设置”里，普通用户无需修改；区间重叠、名称重复、无效路由或无效升阶目标会被自动修复并在保存/导入时提示修复项；只有“修复后仍没有普通档”这类无法安全降级的问题才会被拦截。
- 手工改 Profile YAML 或旧 `state.json` 与 UI 导入采用同一套归一化规则：非法但可修复的字段自动修复，缺失档位按模板补齐，不再出现「YAML 能加载、粘贴导入却报错」的不一致。
- 区间允许留空档（例如 0–1、2–3），不要求连续。

### 从 configVersion 1 迁移

旧配置（`configVersion: 1`、只有 T1–T4 路由链）会自动迁移到 `configVersion: 2`：

- 旧 `label` 自动转为档位 `name`，并补齐 `description`、`role`、`minScore`、`maxScore`；
- T4 识别为审查档（`role: review`），不参与分数映射；
- 缺失档位按默认四档补齐，用户已有的 `dsh` / `cli` / `preferBackend` / `escalateTo` 保留；
- 未知字段保留；首次在 UI 保存后写入 `tierLayout: custom` 与完整档位，之后删除的档位不会因合并而复活；
- 迁移在启动时内存生效，因此旧 YAML 在首次保存前仍显示 `configVersion: 1`，行为不受影响。

---

## CLI 自适应选择

- **static（默认）**：完全遵循每档 `cli[]` 的顺序，只过滤未安装的 CLI，行为最可预期。
- **adaptive**：在配置链基础上：
  1. 自动追加本机已安装但未写入配置的 CLI（按档位启发式排序）；
  2. 仅对自动追加的候选使用 EWMA 延迟与近期成功率微调；
  3. 你显式配置的 CLI 始终按列表自上而下依次尝试，不改变显式 `model` / `effort`。
- Antigravity CLI 的可执行文件是 `agy`，插件会自动映射；首次使用前需先完成一次交互式登录。
- 所有 CLI 都必须自行安装并完成登录；插件只探测 `PATH` 与本地配置文件，不读取 token。

---

## 环境诊断与故障排查

在插件详情页点 **运行诊断**，或让 Agent 调用：

```json
{ "action": "doctor" }
```

`router_status` 会逐项检查：DSH `ctx.llm` 目录、`subagent-model-selection` 开关、本机 CLI、CLI 选择模式、本地模型、`ctx.jobs`、`dsh-cost-meter`、账本与后台队列，并给出可操作建议。

安装层问题（包内容缺失、exports 指向不存在的文件、bundle patch 未随包发布）不需要启动 DSH 即可排查：

```bash
node node_modules/dsh-agent-router/scripts/doctor-install.mjs            # 人类可读
node node_modules/dsh-agent-router/scripts/doctor-install.mjs --json     # 机器可读，出错时退出码 1
node node_modules/dsh-agent-router/scripts/doctor-install.mjs --profile desktop  # 附带挂载状态
```

`--package <dir>` 可检查任意已解压/已安装的副本；doctor 只读 manifest 与文件存在性，不加载插件、不联网。

| 现象 | 排查 |
|---|---|
| 设置页空白 / `service unavailable` | 更新后完整重启 DSH；确认插件已启用；运行诊断查看 RPC 是否挂载。 |
| 原生子智能体不换模型 | 开启 `subagent-model-selection-settings`，并把目标模型加入 `allowedModels`。 |
| CLI 显示未安装 | 确认命令在 `PATH` 中、已登录；Windows 下插件会解析 `.cmd` 包装器。 |
| 本地模型没有出现 | 确认 Provider 已在 DSH `ctx.llm` 注册且能列出模型；必要时在 `localProviders` 显式填写。 |
| Worktree 未创建 | 目录不是 Git 仓库，或当前为只读权限；非 Git 目录会降级为普通执行。 |
| 路由一直冷却 | 用 `router_status` 的 `clear_cooldowns`，或检查最近的失败原因。 |

---

## 适用边界（明确不做什么）

与其他插件的命名空间、存储与降级约定，以及本轮未采纳项和应拆为独立插件的方向，统一记录在 [docs/BOUNDARIES.md](docs/BOUNDARIES.md)。

**适用**

- 在 DSH 中按难度分配 DSH 原生模型 / 本机 Agent CLI。
- 需要失败降级、升阶、熔断、会话续接、后台队列与 Worktree 隔离的多 Agent 工作流。
- 已自行安装并登录本机 CLI，或已在 DSH 注册本地/远程模型的用户。

**不适用 / 不负责**

- **不代理模型请求**：不内置 HTTP 网关、不转发 API、不管理 API Key。
- **不托管或下载模型**：本地模型必须由用户先在 DSH 中注册并运行。
- **不替代 DSH 生命周期管理**：插件只调用 `startActivation` / `sendMessage`，遵循 DSH 的深度、权限与 allowlist 限制。
- **不保证 CLI 可用性**：CLI 的安装、登录、配额、版本兼容由用户负责。
- **不修改业务代码**：除被派发的子智能体/CLI 自身产生的改动外，插件不做代码编辑。
- **Worktree 仅限 Git 仓库**：非 Git 目录、裸仓库或权限不足时会降级。
- **不是通用任务队列**：后台队列面向本插件的 CLI/子智能体派发，不承接任意 DSH 任务。

---

## 安全与隐私

- 账本只写入 `~/.dsh/agent-router/state.json`（可用 `ledgerFile` 覆盖），记录运行状态、冷却与聚合指标。
- CLI 探测只读取常见配置文件的**模型名**与默认模型，不读取或上报密钥。
- 本地模型识别只基于 Provider ID / 名称 / baseURL 字符串匹配，不发起网络探测。
- 所有执行均在用户本机；插件不含遥测与外部上报。

---

## 开发与验证

```bash
npm run build:client   # 修改 client/src/ 后重新生成 client.js
npm test               # 单元测试（定级、路由、队列、Schema、诊断等）
npm run verify         # 清单、Schema、locale、Typert 三方一致、语法
npm run release:check  # 版本、市场索引、npm pack 文件与体积
npm run smoke:dsh      # 真实 DSH 临时 profile 加载冒烟（未安装时自动跳过）
npm run market:index   # 生成本地市场索引 market/index.json
```

> 当前仓库只做本地校验与产物生成；`npm publish`、打 tag、市场索引上线等对外发布动作需维护者人工确认。发布清单见 [docs/RELEASE.md](docs/RELEASE.md)。

### 仓库结构

| 路径 | 说明 |
|---|---|
| `index.js` | Host 入口：`apply` / `inject` / 工具注册 |
| `lib/` | 路由核心：定级、档位、配置、候选、会话、账本 |
| `lib/router/rpc.js` | 暴露给浏览器端的 RPC 服务 |
| `client/src/` | 浏览器 bundle 源码；`client.js` 是构建产物 |
| `scripts/` | 构建、校验、市场索引、冒烟测试 |
| `test/` | `node --test` 测试（单元、CLI fixture、契约 E2E） |
| `docs/` | 架构细节、发布流程、市场文案 |
| `market/` | 生成的市场索引与图标 |

### 参与贡献

- 开发环境、四道门禁与提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)。
- 安全问题请通过 [SECURITY.md](SECURITY.md) 的私有渠道报告，不要公开提交漏洞细节。
- 社区行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

---

## License

MIT
