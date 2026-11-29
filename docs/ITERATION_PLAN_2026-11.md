# dsh-agent-router 迭代方案（2026-11）

> **状态：历史归档。** 本文记录 `1.3.0` 时期的规划，其中关于固定四档、旧 RPC 数量与旧配置
> 结构的内容已不再准确；当前行为以 `README.md` / `README.en.md` 与代码为准。

> 基线：`dsh-agent-router@1.3.0`（本地 `main` HEAD `2fa4f40`）
> 范围：**仅方案，不改代码**
> 关联文档：`docs/ARCHITECTURE_DIAGNOSIS_AND_PLAN.md`、`docs/IMPLEMENTATION_PLAN.md`、`docs/RELEASE.md`
> 目标版本：`v1.4.0`（可靠性）→ `v1.5.0`（路由质量）→ `v1.6.0`（产品化）

---

## 0. 摘要

### 0.1 当前判断

v1.3.0 已经完成“从单文件插件到领域模块”的结构性改造：Host 组合根收敛到 `lib/plugin.js`，默认策略、模型评分、配置归一化、RPC 契约、后台任务、CLI 适配、Worktree 与诊断各自有独立模块；Client 也改为 `client/src/` 多文件构建。功能面已经覆盖难度路由、DSH/CLI 双执行端、冷却与升阶、后台队列、会话续接、Worktree、设置页与环境诊断。

但当前的主要矛盾已经从“功能有没有”转为“是否可信、可解释、可运维”：

1. **Host/Client 契约缺少显式握手**。最近一次 `diagnose` HTTP 404 的根因是 Host 进程启动早于新端点写入，浏览器 bundle 已更新而 Host 仍在旧契约。当前仅靠 `verify` 保证源码一致，运行期没有版本/端点校验。
2. **失败处理没有错误分类**。当前 `tryTier` 对所有候选失败一视同仁地冷却、顺延和升阶；鉴权错误、参数错误、用户取消也会被当作“可重试失败”，造成无效等待与错误升阶。
3. **运行中不可观测**。后台任务只在 settled 后展示结果，缺少运行中进度、耗时、当前候选与取消入口的实时刷新。
4. **路由质量缺少评估闭环**。EWMA 只看本机历史，没有能力元数据（上下文窗口、工具调用、视觉、结构化输出）过滤，也没有离线评测或影子对比。
5. **真机兼容矩阵仍未闭环**。`smoke:dsh` 已能验证加载，但 CI 尚未覆盖真实 Settings 交互、四个 CLI 的 JSON/会话续接，以及不同 DSH/Node 组合。

### 0.2 推荐主线

**先建立可信基线，再提升路由质量，最后做产品化。**

- `v1.4.0`：契约握手、错误分类、运行中状态、真机 E2E 与 CLI 矩阵（P0）。
- `v1.5.0`：能力感知路由、反馈与评测、会话生命周期、安全护栏、Worktree 并发（P1）。
- `v1.6.0`：配置预设与迁移、市场与多语言、全工具卡片与解释性面板、指标导出与覆盖率（P2）。

### 0.3 明确不做

- 不做模型代理/API 网关，不转发请求、不托管 API Key。
- 不内置或下载模型；本地模型必须已在 DSH `ctx.llm` 注册。
- 不替代 DSH 的 Agent/Job 生命周期，不抢子智能体所有权。
- 不把插件做成通用任务队列；后台队列只服务本插件的派发。
- 本轮不执行任何 npm 发布、打 tag 或市场索引上线。

---

## 1. 当前基线与增量范围

### 1.1 已落地能力（作为本方案前提）

| 能力 | 当前实现 | 证据 |
|---|---|---|
| 领域拆分 | `index.js` 仅保留插件表面；组合根在 `lib/plugin.js`；路由域在 `lib/router/*` | `index.js`、`lib/plugin.js` |
| 单一事实源 | 默认策略、评分、配置限制、RPC 端点分别集中 | `lib/defaults.js`、`lib/model-score.js`、`lib/config-limits.js`、`lib/rpc-contract.js` |
| 双执行端路由 | DSH 原生 + 4 个本机 CLI；冷却、顺延、升阶 | `lib/router/candidates.js`、`lib/router/tools.js` |
| CLI 自适应 | `cliSelection: static/adaptive`，补全已安装 CLI 并按 EWMA 排序 | `lib/router/cli-select.js` |
| 本地模型可选 | `allowLocalModels/localProviders`，默认关闭 | `lib/router/local-models.js` |
| 后台任务 | 优先 `ctx.jobs`，回退 `CliTaskQueue`；可取消 | `lib/job-runner.js`、`lib/task-queue.js` |
| 诊断 | `router_status doctor`、`diagnose` RPC、设置页面板、404 降级 | `lib/router/doctor.js`、`lib/diagnose-fallback.js` |
| 设置页 | 全局策略、四档路由、拖拽排序、试算、保存/重置、诊断 | `client/src/30-ui.js` |
| 发布基线 | 8 个 RPC 端点、市场索引、release:check、smoke:dsh | `npm run verify/release:check/smoke:dsh` |

### 1.2 仍存在的关键缺口

| 编号 | 缺口 | 影响 | 优先级 |
|---|---|---|---|
| G1 | 运行期无 Host/Client 契约握手 | 新 Client + 旧 Host 时出现 404；只能靠 404 后降级 | P0 |
| G2 | 失败未分类，冷却/升阶策略粗放 | 鉴权/参数/取消错误被误重试；无效等待与错误升阶 | P0 |
| G3 | 无运行中进度与状态查询 | 后台任务黑盒；无法在卡片内看候选、耗时、取消 | P0 |
| G4 | 真机 E2E 与 CLI 矩阵不在 CI | 清单、Settings、CLI 输出漂移只能在用户机器暴露 | P0 |
| G5 | 无模型能力元数据过滤 | 长上下文/视觉/工具调用任务可能路由到不满足的模型 | P1 |
| G6 | 无路由质量反馈与离线评测 | 无法证明“改策略更好”，只能凭感觉调参 | P1 |
| G7 | 会话注册表与保留策略缺失 | 续接依赖账本字段，跨 CLI/DSH 的清理与 fork 不统一 | P1 |
| G8 | 安全护栏不足 | CLI 权限模式、密钥脱敏、Worktree 路径约束缺少统一策略 | P1 |
| G9 | Worktree 并发只靠进程内计数 | 多实例/多窗口可能同时写同一仓库；冲突 UX 不足 | P1 |
| G10 | 配置无版本迁移/预设 | 升级后字段漂移，团队共享配置困难 | P2 |
| G11 | 仅 en/zh locale；`dshhub` 非官方字段 | 市场展示与多语言体验不完整 | P2 |
| G12 | 仅 `router_dispatch` 有专用卡片 | 其他工具缺少解释性与可操作 UI | P2 |

### 1.3 与旧诊断文档的关系

| 旧方案项 | 当前状态 | 本方案处理 |
|---|---|---|
| 阶段 0（配置正确性、真实加载基线） | 大部分已完成；`smoke:dsh`、`engines.node`、client inject、官方 index 已落地 | 不重复；仅保留后续契约测试 |
| 阶段 1（Host/Client 解构、单一事实源） | 已完成 | 不重复 |
| 2.2–2.7（tier 默认值、settings auto=false、native jobs、工具校验、RPC 单源、通知来源） | 已完成 | 不重复 |
| 2.1（替换手写 Schemastery 垫片） | 暂缓，采用“先兼容” | 本方案不强制；仅在 G10 迁移时评估 |
| 3.1（官方 `index.json`） | 已完成 | 不重复；G11 只做多语言与字段收敛 |
| 3.2–3.7（locale、presentCall、toolview、OIDC、覆盖率、文档） | 部分未完成 | 映射到 v1.6.0 的 G11/G12/G13 |
| 旧 Roadmap：流式进度、CLI 矩阵、真机 UI 验收 | 未完成 | 提升为 v1.4.0 的 G3/G4 |

---

## 2. 同类项目可借鉴的机制

| 项目/资料 | 核心机制 | 借鉴 | 不照搬 |
|---|---|---|---|
| **claude-code-router** | 按场景（default / background / think / longContext）分配模型；提供 fallback；支持 provider transformer | 场景化路由键、按场景 fallback、CLI 侧重试 | 不做请求协议转换与网关代理；DSH 已负责 provider 接入 |
| **LiteLLM Router** | fallback 链、`context_window_fallbacks`、cooldowns、固定/指数重试、weighted failover、延迟/用量路由 | 上下文窗口 fallback、冷却与重试语义、按 order 逐级尝试 | 不引入 Redis/代理服务；保持本地零运行时依赖 |
| **RouteLLM（LMSYS）** | 用成本阈值/偏好路由在强弱模型间选择；强调离线评测与成本-质量曲线 | 成本阈值、离线 golden tasks、影子对比 | 暂不训练 ML 路由器；先规则 + EWMA + 评测 |
| **OpenRouter Provider Routing** | `models` 数组按优先级 fallback；provider 排序、`partition` 分组；BYOK 优先级 | 显式有序 fallback、模型分组、BYOK 式“用户自有路由优先” | 不做托管多 provider 网关 |
| **Portkey AI Gateway** | fallback/loadbalance/conditional 可组合；按 `on_status_codes` 触发失败转移 | 按错误码触发、可组合策略 | 不引入外部网关与账号体系 |
| **aider** | `architect` / `editor` / `weak_model` 三角色；按角色选模型 | 在“难度档”之外增加“角色链”（规划/执行/摘要/审查） | 不复制其 edit-format 与 repo-map |
| **LangChain `with_fallbacks`** | 顺序尝试 fallback；`exceptions_to_handle` 精确控制哪些异常触发 | 错误白名单/黑名单，而非“所有错误都重试” | 不引入 LangChain 运行时 |
| **Claude Code Subagents** | 子智能体可在定义中指定 `model`，否则继承父会话 | 为每个子智能体/档位显式模型；尊重父路由回退 | 不复制其权限与工具集 |
| **Codex CLI / Gemini CLI / OpenCode CLI** | `exec/resume`、`--output-format json`、`--continue/--session` | 统一会话 ID、JSON 输出、续接能力矩阵 | 不假设所有 CLI 都支持 fork/流式 |
| **DSH 官方 Typert 说明** | Host manifest 的 `package` 必须等于包名；否则 gateway 返回 404 | 契约握手与 manifest 校验必须运行期可见 | 不绕过 Typert loader |

> 结论：本项目应继续做“**编排层**”，而不是“**网关层**”。可借鉴的是 fallback/错误分类/能力元数据/评测方法，不可借鉴的是代理、密钥托管与协议转换。

---

## 3. 功能项与取舍

### 3.1 v1.4.0：可靠性与可观测性（P0）

| 编号 | 功能项 | 目标 | 取舍 | 验收 |
|---|---|---|---|---|
| F1 | Host/Client 契约握手 | 启动即发现 Host/Client 端点或版本不一致，避免 404 | 只加一个轻量字段与比较，不做完整语义化协商 | 新旧 Host 组合均给出明确提示；`diagnose` 不再裸 404 |
| F2 | 错误分类与重试策略 | 鉴权/参数/取消不重试；限流/超时/网络按策略冷却；上下文溢出切换长上下文/CLI | 先做保守规则表，不追求覆盖所有 provider 错误码 | 每类错误有单测；无错误升阶 |
| F3 | 运行中进度与状态 | 卡片展示当前候选、耗时、进度、取消；终态与账本一致 | 先轮询 `getRunStatus`，不做 SSE/WebSocket | 1.5s 刷新；取消后状态一致 |
| F4 | 真机 E2E 与 CLI 矩阵 | CI 覆盖 DSH 加载、Settings 保存、四个 CLI 的 JSON/续接 | 真实 CLI 矩阵放 nightly；PR 用 fixture CLI 保证稳定 | PR 必过 smoke；nightly 矩阵报告 |

**F1 设计要点**

- `getState` 增加 `contract: { version, endpoints }`；`version` 由端点名排序后哈希得到，避免手写版本号。
- Client 用内联的 `RPC_ENDPOINTS` 计算期望值并比较；不一致时：
  - 顶部显示“Host 需要重启”横幅；
  - 诊断按钮直接走 `getState` 降级路径，不再先打 `diagnose`；
  - 保存配置等旧端点继续可用。
- 旧 Host 没有 `contract` 字段时按 Legacy 处理，提示“重启 Host 以启用完整诊断”。
- 未来新增端点必须同时通过 `verify` 的三方一致校验。

**F2 设计要点**

- 新增纯函数错误分类器，输出：`category`、`retryable`、`cooldownMultiplier`、`escalate`、`userHint`。
- 分类建议：
  - `auth` / `invalid_request` / `cancelled`：不重试、不升阶；
  - `rate_limit` / `timeout` / `network`：冷却 + 顺延；
  - `model_unavailable`：跳过候选，不冷却整档；
  - `context_overflow`：优先长上下文候选或 CLI；
  - `unknown`：最多一次重试，再冷却。
- CLI 适配器负责把 stderr/JSON 错误归一化为上述类别；DSH 子智能体错误同样映射。
- 配置项只暴露少量开关（如 `retryPolicy.mode: conservative|balanced`），避免表单膨胀。

**F3 设计要点**

- 新增 `getRunStatus({ runId })`，返回 `status/progress/elapsedMs/currentCandidate/tier/attempts`。
- 卡片在 `queued/running` 时轮询，终态停止；取消按钮复用 `cancelRun`。
- 账本、Job 记录、卡片三处状态必须一致；以 Job 状态为优先来源。

**F4 设计要点**

- `smoke:dsh` 扩展为断言 `getState.contract` 与 Client 端点一致。
- 增加 fixture CLI（脚本模拟 JSON 输出、错误码、会话 ID），在 CI 中跑四后端适配器。
- 真实 `claude/codex/gemini/opencode` 矩阵放 nightly 或手动 workflow，避免 PR 因外部网络/额度不稳定。
- Settings 保存走查用临时 profile，验证 `cordis.patch.yml` 写入与回读一致。

### 3.2 v1.5.0：路由质量与安全边界（P1）

| 编号 | 功能项 | 目标 | 取舍 | 验收 |
|---|---|---|---|---|
| F5 | 能力感知过滤 | 按上下文窗口、工具调用、视觉、结构化输出、延迟/成本等级过滤候选 | 元数据未知时“不阻断、只降权”；不发起网络探测 | 长上下文/视觉任务不再选错模型 |
| F6 | 反馈与离线评测 | 记录质量反馈；用 golden tasks 对比策略；支持影子模式 | 先本地评估，不做自动学习；默认不采集遥测 | 评测报告可复现；策略变更可对比 |
| F7 | 会话生命周期 | 统一会话注册表、保留策略、fork/清理；跨 DSH/CLI 续接 | 只支持 CLI 实际支持的 fork；默认保留最近 N 条 | 续接/清理/失败恢复测试通过 |
| F8 | 安全护栏 | 只读默认、命令/路径白名单、密钥脱敏、提示注入边界 | 严格默认可能降低便利性，提供显式放宽 | 注入/路径穿越/密钥泄漏测试通过 |
| F9 | Worktree 并发与冲突 | 仓库级锁、合并队列、冲突提示、陈旧清理、备份分支 | 先做单机文件锁，不做分布式锁 | 双窗口并发写同一仓库不互相覆盖 |

**F5 设计要点**

- 能力元数据来源优先级：DSH provider/model 信息 > 本地能力表 `lib/model-capabilities.js` > CLI 配置/版本探测。
- 任务需求提取：上下文长度、是否含图片、是否需要工具调用/结构化输出、是否需要推理强度。
- 未知能力不直接排除，放入“未知”桶并排在已知满足者之后；避免误杀新模型。
- 长上下文 fallback 参考 LiteLLM 的 `context_window_fallbacks` 思路。

**F6 设计要点**

- 反馈入口：`router_status` 增加 `rate_run`，或在 `router_dispatch` 结果中附带可选 `quality`；先做最小字段，不新增工具。
- 评测脚本 `scripts/eval-routing.mjs`：读取 golden tasks 与账本，输出每档成功率、平均延迟、成本、升阶率、误路由率。
- 影子模式：同一任务只做计划不执行，记录“若按新策略会选谁”，与真实结果对比。
- 评测数据默认只在本机；不引入外部上报。

**F7/F8/F9 设计要点**

- 会话注册表独立于运行账本，字段包含 `runId/backend/sessionId/tier/updatedAt/status`，支持按时间/仓库清理。
- 安全护栏与 CLI 执行器解耦：统一 `permissionMode`、环境变量清洗、输出脱敏、Worktree 路径必须在允许根目录内。
- Worktree 锁以仓库根为键，持有期间禁止同仓库的第二个合并；失败保留分支并给出回滚命令。

### 3.3 v1.6.0：产品化与生态（P2）

| 编号 | 功能项 | 目标 | 取舍 | 验收 |
|---|---|---|---|---|
| F10 | 配置版本与预设 | `configVersion` + 迁移；`safe/cost/quality` 预设；导入导出 | 预设只提供起点，不覆盖用户显式值 | 旧配置可无损迁移；导入导出往返一致 |
| F11 | 市场与多语言 | locale 补齐；市场元数据单源生成；`dshhub` 定位收敛 | 优先 en/zh/ja；其余按社区贡献 | 索引校验通过；字段不漂移 |
| F12 | 全工具卡片与解释性 | `router_plan/status/continue` 专用卡片；展示定级理由、候选排序、冷却/预算原因 | 先只读展示，不做复杂交互 | 卡片与工具输出一致 |
| F13 | 指标导出与工程质量 | 本地 JSON/CSV 指标导出；测试拆分；覆盖率门槛 | 不做云端监控；导出默认关闭 | 覆盖率达标；导出可复现 |

**F10 设计要点**

- `configVersion` 写入 Profile；读取时按版本执行迁移表，迁移失败保留原文件并提示。
- 预设只影响未显式设置的字段；保存时记录来源，避免“预设偷偷改用户配置”。
- 导入导出支持 JSON，YAML 通过 DSH 现有 Profile 编辑器完成，避免新增 YAML 依赖。

**F11 设计要点**

- 市场索引、locale、README 徽章由同一份元数据生成；`dshhub` 要么删除，要么在 README 明确“私有元数据，DSH 不消费”。
- 多语言先补 ja，再按贡献补 es/fr/de/ru/pt；Client 已有字典回退，不会阻塞。

**F12/F13 设计要点**

- 解释性面板复用 `router_plan` 的 `classification.reasons`、候选顺序、冷却、EWMA、预算/上下文提示；不新增重复计算。
- 指标导出只包含聚合数据（档位、候选、耗时、成功率、成本），默认不含 prompt/输出正文。
- 测试按模块拆分，保留现有 `--test-isolation=none`；覆盖率门槛先设软门槛，稳定后转硬门槛。

---

## 4. 优先级与阶段划分

### 4.1 优先级定义

- **P0**：影响正确性、安全性或用户信任；不完成不进入新功能。
- **P1**：形成差异化与质量闭环；可在 P0 稳定后并行。
- **P2**：产品化与生态完善；不阻塞核心使用。

### 4.2 版本与退出标准

| 版本 | 主题 | 包含项 | 退出标准 |
|---|---|---|---|
| `v1.4.0` | 可靠性与可观测性 | F1–F4 | 新旧 Host 组合无裸 404；错误分类单测齐全；运行中可看进度/取消；CI 含 smoke 与 fixture CLI 矩阵 |
| `v1.5.0` | 路由质量与安全 | F5–F9 | 能力过滤生效；评测报告可复现；会话/Worktree 并发测试通过；安全用例通过 |
| `v1.6.0` | 产品化与生态 | F10–F13 | 配置迁移/导入导出通过；市场索引与 locale 完整；工具卡片与指标导出可用；覆盖率达标 |

### 4.3 推荐实施顺序

```text
v1.4.0
  F1 契约握手
    ├─ F3 运行中状态（复用 contract/version）
    └─ F4 真机 E2E（断言 contract）
  F2 错误分类
    └─ F4 fixture CLI（验证错误映射）

v1.5.0
  F5 能力元数据
    └─ F6 反馈与评测（用能力过滤后的候选）
  F7 会话生命周期
  F8 安全护栏
  F9 Worktree 并发（依赖 F8 的路径约束）

v1.6.0
  F10 配置迁移/预设
  F11 市场/多语言
  F12 工具卡片/解释性（依赖 F1/F3）
  F13 指标/覆盖率
```

---

## 5. 依赖关系

| 依赖 | 说明 |
|---|---|
| F1 → F3/F12 | 运行中状态与解释性面板需要稳定的契约版本与端点集合 |
| F2 → F6 | 评测需要统一的成功/失败/取消分类，否则指标不可比 |
| F4 → F5/F6 | 没有真机与 CLI 矩阵，能力过滤和评测结论不可信 |
| F5 → F6 | 评测要基于“满足任务能力”的候选集，而不是全量候选 |
| F7 → F9 | 会话与 Worktree 都属于运行生命周期；先统一会话状态，再做并发锁 |
| F8 → F9 | Worktree 合并必须先有路径约束、权限模式与脱敏 |
| F10 → F11 | 市场/预设依赖稳定的配置 schema 与迁移机制 |
| F1 → F12 | 解释性面板需要读取 contract 与运行状态 |

**外部依赖**

- DSH 版本：继续以 `engines.dsh` 约束；关键 API（`ctx.jobs`、Typert、`subagent-model-selection`）变化必须由 smoke 与契约测试捕获。
- CLI 版本：`claude`、`codex`、`gemini`、`opencode` 的输出/参数可能漂移；适配器与 fixture 必须解耦。
- GitHub/网络：真实 CLI 矩阵与 npm 发布依赖外网；失败时应跳过而非阻塞 PR。

---

## 6. 风险与缓解

| 风险 | 影响 | 缓解 | 回滚 |
|---|---|---|---|
| DSH Typert/Job API 漂移 | Host 启动失败、端点 404 | `verify` 三方一致 + `getState.contract` 握手 + smoke:dsh | 保留手写契约与旧端点；按版本切回 |
| 新 Client + 旧 Host | 404、设置页不可用 | F1 启动检查；旧 Host 自动降级；明确重启提示 | 关闭新端点调用，仅用旧端点 |
| CLI JSON/参数漂移 | 解析失败、会话丢失 | fixture 测试 + nightly 真机矩阵 + 适配器版本探测 | 按后端禁用或降级为文本解析 |
| 错误分类误判 | 该重试的不重试/不该重试的重试 | 保守默认；未知错误最多一次；日志记录分类依据 | 配置切回“旧行为”开关 |
| 路由策略回归 | 成本上升或质量下降 | golden tasks + 影子模式 + EWMA 可关闭 | 保留旧策略文件，按配置回滚 |
| 安全护栏过严 | 用户任务被阻断 | 只读默认仅用于审查档；提供显式放宽 | 关闭严格模式 |
| Worktree 锁泄漏 | 后续任务被阻塞 | 锁超时 + 进程退出清理 + `prune_worktrees` | 手动删除锁文件/分支 |
| 评测数据隐私 | 代码/prompt 泄漏 | 默认只存聚合指标；导出需显式开启 | 删除本地评测文件 |
| 发布元数据漂移 | 市场展示错误 | 单一元数据生成 + release:check | 保留上一版索引 |

---

## 7. 验收与度量

### 7.1 每阶段必跑

```bash
npm test
npm run verify
npm run release:check
npm run smoke:dsh
```

### 7.2 新增门禁（按阶段）

| 阶段 | 命令/检查 | 通过标准 |
|---|---|---|
| v1.4.0 | `npm run test:e2e` | 临时 profile 加载、Settings 保存回读、`getState.contract` 一致 |
| v1.4.0 | `npm run test:cli-fixtures` | 四后端 fixture 的 JSON/错误/会话 ID 全部通过 |
| v1.4.0 | `npm run test:cli-smoke`（nightly） | 真实 CLI 矩阵无回归，失败有报告 |
| v1.5.0 | `npm run eval:routing` | golden tasks 报告可复现，策略对比有结论 |
| v1.5.0 | 安全用例 | 注入、路径穿越、密钥脱敏、只读默认全部通过 |
| v1.6.0 | `npm run test:coverage` | 覆盖率达到约定门槛 |
| v1.6.0 | `npm run market:index && npm run release:check` | 索引/locale/打包一致 |

### 7.3 产品指标

- **可靠性**：`diagnose` 裸 404 = 0；后台任务取消后状态不一致 = 0；升阶误触发 = 0。
- **可观测性**：运行中卡片 1.5s 内刷新；终态与账本/Job 一致率 100%。
- **路由质量**：golden tasks 成功率不低于基线；平均成本/延迟可对比；误路由率下降。
- **兼容性**：四个 CLI 的 JSON、会话续接、错误分类矩阵通过；DSH 目标版本 smoke 通过。
- **安全**：只读档不产生写操作；输出脱敏覆盖已知密钥模式；Worktree 路径不越界。

---

## 8. 方案取舍说明

### 8.1 为什么先做可靠性，而不是先做“智能路由”

当前用户最先感知的是 404、任务黑盒、错误重试与配置不一致。没有契约握手和错误分类，任何“更聪明的路由”都无法证明有效，且会把问题放大。RouteLLM 的价值建立在可评测的基线上；LiteLLM/Portkey 的价值也首先来自稳定的 fallback 与错误处理。

### 8.2 为什么暂不替换手写 Schema、暂不引入 ML 路由器

- 手写 Schema 已在真实 Settings 中通过保存/重置走查；替换收益主要是“官方形状一致”，但迁移风险高，放到配置版本化阶段处理。
- ML 路由器需要训练数据与持续评估；当前样本量不足，先做规则 + EWMA + golden tasks，避免“看起来智能但不可解释”。

### 8.3 为什么保留零运行时依赖

DSH `link:` 安装与离线环境要求插件可直接加载。新增能力优先用 Node 内置模块与本地纯函数；测试/评测工具如需 devDependency，必须与运行时依赖隔离。

---

## 9. 参考项目与资料

### 9.1 路由、fallback 与评测

1. claude-code-router（场景路由与 fallback）：<https://github.com/musistudio/claude-code-router>；fallback 机制说明：<https://deepwiki.com/musistudio/claude-code-router/6.8-fallback-mechanisms>
2. LiteLLM Router（fallback、cooldown、context-window fallback、weighted failover）：<https://docs.litellm.ai/docs/routing>、<https://docs.litellm.ai/docs/proxy/load_balancing>
3. RouteLLM（成本-质量路由与评测）：<https://www.lmsys.org/blog/2024-07-01-routellm/>
4. OpenRouter Provider Routing（models 优先级、provider sort/partition）：<https://openrouter.ai/docs/guides/routing/provider-selection>、<https://openrouter.ai/blog/insights/reliability-failover/>
5. Portkey AI Gateway（fallback/loadbalance 组合、按状态码触发）：<https://portkey.ai/docs/product/ai-gateway/fallbacks>
6. LangChain fallbacks（顺序 fallback 与 `exceptions_to_handle`）：<https://python.langchain.com/docs/expression_language/how_to/fallbacks>
7. aider（architect/editor/weak model 三角色）：<https://aider.chat/docs/config/options>、<https://deepwiki.com/Aider-AI/aider/7.4-three-tier-model-system>

### 9.2 Agent/CLI 与会话

8. Claude Code Subagents（子智能体 `model` 字段）：<https://code.claude.com/docs/en/sub-agents>
9. OpenAI Codex CLI（`exec/resume`、结构化输出）：<https://github.com/openai/codex>
10. Gemini CLI（headless JSON、session resume）：<https://geminicli.com/docs/cli/headless/>、<https://geminicli.com/docs/cli/session-management/>
11. OpenCode CLI（`--continue` / `--session`）：<https://opencode.ai/docs/cli/>

### 9.3 DSH 与本仓库资料

12. DeepSeek Harness 官方站点：<https://www.deepseek.com/harness/>
13. DSH 插件开发指南（社区）：<https://deepseekharnessplugins.com/zh/learn>
14. Typert manifest 404 说明（社区项目 LOCAL_DEVELOPMENT）：<https://github.com/ph4310823/dsh-edex-sonar-ui/blob/HEAD/LOCAL_DEVELOPMENT.md>
15. 本仓库：`docs/ARCHITECTURE_DIAGNOSIS_AND_PLAN.md`、`docs/IMPLEMENTATION_PLAN.md`、`docs/RELEASE.md`、`README.md` / `README.en.md`
16. 本机 DSH 官方文档：`@deepseek-ai/dsh/docs/subsystems/typert.zh.md`、`jobs.zh.md`、`settings.zh.md`、`docs/user/guide/plugin-market.md`

---

## 10. 下一步

1. 确认本方案的版本节奏与 P0 范围（尤其是 F1/F2/F3/F4 是否全部进入 v1.4.0）。
2. 若确认，先为 F1/F2 建立设计草案与测试清单，再进入实现；实现阶段继续保持“每次改动跑 test/verify/release:check/smoke:dsh”。
3. 对外发布仍等待维护者确认，不在本方案内执行。
