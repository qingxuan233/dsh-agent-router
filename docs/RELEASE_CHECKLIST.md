# 发布前清单

> **持续维护的唯一清单是 [docs/RELEASE.md](RELEASE.md)。** 本文件只记录"某次发布实际做了什么"，
> 不再写死 RPC 端点数量、tarball 体积、提交哈希等易过期数字——这些以 `npm run verify`、
> `npm run release:check` 的实时输出和 `git log` 为准。
>
> 本次快照对应 `package.json` 中的版本（本轮为 `1.8.0`），生成时间 2026-11-29。

## 1. 本次发布状态

| 项目 | 状态 |
|---|---|
| 包版本 / engines | 以 `package.json` 为准 |
| 本地门禁 | `npm test`、`npm run verify`、`npm run release:check`、`npm run smoke:dsh` 全部通过（本次） |
| 工作区 | 干净（不含未跟踪的 `.claude/` 内部产物） |
| 推送 | **未执行**（本轮只要求提交到本地） |
| `npm publish` / tag / 市场索引部署 | **未执行**，需维护者逐项确认 |

本次发布包含的行为变化：

- 审查意图只在任务不含写操作动词时生效，修复类任务不再被路由到只读审查档。
- 取消审查勾选后自动获得合法区间，不再因 `[0, ∞)` 重叠而无法保存。
- 档位区间重叠、重名、无效路由/升阶目标改为自动修复并提示；导入与 Profile 路径行为一致。
- 档位级未知字段在保存与模板切换时保留。
- `smoke:dsh` 增加打包入口激活阶段的校验。

## 2. 维护者本人必须操作的事项

### 2.1 版本与文案决策

- [ ] 确认发布版本号（当前建议：`1.8.0`，行为新增且无破坏性变更）。
- [ ] 确认是否打 `v<version>` tag（对外发布动作，需明确授权）。
- [ ] 评审 `README.md`、`README.en.md` 的能力与行为描述。
- [ ] 评审 `locale/*.json` 的市场文案（索引直接使用）。

### 2.2 凭证

- [ ] 准备可访问 GitHub 的网络环境与推送凭据。
- [ ] 确认 npm 发布身份（OIDC Trusted Publishing 或 `NPM_TOKEN`）与账号 2FA。
- [ ] 确认仓库 Actions 发布 workflow 与 npm 包的 Trusted Publisher 绑定关系。

### 2.3 托管

- [ ] 准备 `market/` 静态托管（`index.json` 与 `icons/` 同级），使用 HTTPS。
- [ ] 在 DSH **Plugins → Discover → Add index source** 中登记索引 URL。
- [ ] 确认图标资源可公开访问且不超过体积限制（`release:check` 已校验）。

### 2.4 验收

- [ ] 推送成功后确认远端 CI 通过。
- [ ] 发布后执行 `npm view dsh-agent-router version` 与 `dist.tarball` 核验。
- [ ] 用全新 DSH profile 从 npm 安装一次，确认插件可加载、四个工具可调用。
- [ ] 打开 Settings 页：无契约不一致横幅，诊断、试算、保存/重置正常。
- [ ] 各跑一次 T1 DSH 子智能体与本机 CLI 的 `router_dispatch`，确认运行中状态与取消可用。
- [ ] 在 Discover 中确认市场条目可见、可安装，文案与图标正确。

### 2.5 对外发布动作（默认未执行）

- [ ] `git push origin main`
- [ ] `git tag v<version> && git push origin v<version>`
- [ ] 触发 CI Trusted Publishing 或人工 `npm publish`
- [ ] 部署/更新 `market/index.json` 与 `market/icons/`

## 3. 维护者本机回归命令

```bash
npm run verify
npm test
npm run smoke:dsh
npm run release:check
npm pack --dry-run --json
```

预期：全部通过，且只产生一个 `dsh-agent-router-<version>.tgz`。

## 4. 回滚预案

- npm 版本有问题：`npm deprecate dsh-agent-router@<version> "reason"`，修复后发布新补丁版本。
- 市场索引有问题：回退 `market/index.json` 并重新部署；必要时从 `versions` 移除问题版本。
- 标签/发布错误：删除远端 tag 需维护者确认；不要强推 `main`。
- 插件运行异常：在 DSH 插件页禁用，或将 Profile 中的 `agent-router` patch 回退到上一版本配置。
- 本次以缺陷为单位拆分了提交，可按 commit 逐项 `git revert`。

## 5. 历史记录

- `v1.6.0`：本地检查通过，推送因本机到 `github.com:443` 被阻断而失败；`npm publish`、tag、
  市场索引上线均未执行。该次快照的真实数字见对应 commit，不再在本文件维护。
- 更早的发布记录见 `git log -- docs/RELEASE_CHECKLIST.md`。
