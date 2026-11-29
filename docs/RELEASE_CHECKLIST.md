# 发布前清单（v1.6.0）

> 基线：`dsh-agent-router@1.6.0`，代码提交 `355f407`（本清单另行提交）
> 生成时间：2026-11-29
> 依据：`docs/RELEASE.md`
> 结论：本地发布前自动化检查全部通过；**推送被网络阻断**；`npm publish`、打 tag、市场索引上线均**未执行**。

## 0. 当前状态快照

| 项目 | 状态 |
|---|---|
| 包版本 | `1.6.0`（`package.json`） |
| DSH 兼容 | `>=0.2.2-rc.1 <0.3.0-0` |
| Node 要求 | `>=24.9.0` |
| 工作区 | 干净（本清单提交后） |
| 本地提交 | 代码 `355f407`、`672d5a8`、`213c7c6`、`2fa4f40`、`b9e58f9` + 本清单（领先 `origin/main`） |
| 推送 | **失败**：`Failed to connect to github.com:443 after 21064 ms: Could not connect to server` |
| `npm test` | 43 项通过 |
| `npm run verify` | 通过（13 个 RPC 端点，locale 与资源校验） |
| `npm run release:check` | 通过（`1.6.0`，tarball 130.4 KiB / 61 files） |
| `npm run smoke:dsh` | 通过（临时 profile 加载，未改动本机 DSH profile） |

## 1. 本地已完成（自动化，无需维护者重复）

- [x] `client.js` 与 `client/src/` 同步（`verify` 漂移检查通过）。
- [x] `npm test` 全绿（含 CLI fixture 与契约 E2E）。
- [x] `npm run verify` 通过：清单、exports、locale（en/zh/ja）、图标、Config Schema、Typert 三方一致、全部 JS 语法。
- [x] `npm run smoke:dsh` 输出 `smoke-dsh: OK`。
- [x] `market/index.json` 已生成，`format: 1`，`plugins[0].name` 为 `dsh-agent-router`。
- [x] `npm run release:check` 通过：版本、索引与 package 对齐、图标限制、tarball 文件与体积。
- [x] 配置版本迁移、`safe/cost/quality` 预设、JSON 导入导出、指标导出均已落地并有单测。

## 2. 维护者本人必须操作的事项

### 2.1 版本与文案决策

- [ ] 确认发布版本号：直接 `1.6.0`，还是先出 `1.6.0-rc.1`。
- [ ] 确认是否打 `v1.6.0` tag（打 tag 属于对外发布动作，需明确授权）。
- [ ] 评审 `README.md`、`README.en.md`、`README.zh.md` 的能力与版本描述是否与 1.6.0 一致。
- [ ] 评审 `locale/en.json`、`locale/zh.json`、`locale/ja.json` 的市场文案（索引直接使用）。
- [ ] 确认 `dshhub.capabilities` / `dshhub.permissions` 是否需随新增 RPC（共 13 个）调整；当前未新增工具，仅新增 RPC。
- [ ] 决定 `docs/DETAIL.ja.md` 是否需要非英文/非日文的正式文案（当前为预览图 + 日文 locale）。

### 2.2 凭证

- [ ] 准备可访问 GitHub 的网络环境与推送凭据（当前本机 `github.com:443` 不可达；无 `HTTPS_PROXY`）。
- [ ] 确认 npm 发布身份：OIDC Trusted Publishing 或 `NPM_TOKEN`（二选一），并确认账号 2FA。
- [ ] 确认仓库 Actions 的发布 workflow 与 npm 包的 Trusted Publisher 绑定关系。

### 2.3 托管

- [ ] 准备 `market/` 静态托管（`index.json` 与 `icons/` 同级），使用 HTTPS。
- [ ] 确定索引 URL，并在 DSH **Plugins → Discover → Add index source** 中登记。
- [ ] 确认图标资源可公开访问且不超过 32 KiB（本地已校验）。

### 2.4 验收

- [ ] 推送成功后，确认远端 CI 通过。
- [ ] 发布后执行 `npm view dsh-agent-router version` 与 `npm view dsh-agent-router dist.tarball` 核验。
- [ ] 用全新 DSH profile 从 npm 安装一次，确认插件可加载、四个工具可调用。
- [ ] 打开 Settings 页：无契约不一致横幅，环境诊断、试算、保存/重置正常。
- [ ] 各跑一次 T1 DSH 子智能体与一个本机 CLI 的 `router_dispatch`，确认运行中状态与取消可用。
- [ ] 在 Discover 中确认市场条目可见、可安装，文案与图标正确。

### 2.5 对外发布动作（明确未执行，需维护者逐项确认）

- [ ] `git push origin main`
- [ ] `git tag v1.6.0 && git push origin v1.6.0`
- [ ] 触发 CI Trusted Publishing 或人工 `npm publish`
- [ ] 部署/更新 `market/index.json` 与 `market/icons/`

## 3. 维护者本机回归命令

在网络恢复、凭据就绪后，按顺序执行：

```bash
npm run verify
npm test
npm run smoke:dsh
npm run release:check
npm pack --dry-run --json
```

预期：全部通过，且只产生一个 `dsh-agent-router-1.6.0.tgz`。

## 4. 推送失败记录与连通性判断

原始错误（两次一致，沙箱内外各一次）：

```text
fatal: unable to access 'https://github.com/qingxuan233/dsh-agent-router.git/': Failed to connect to github.com:443 after 21064 ms: Could not connect to server
```

连通性检查：

| 检查 | 结果 |
|---|---|
| DNS `github.com` A 记录 | 可解析（`20.205.243.166`） |
| TCP `github.com:443` | 不可达 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 未设置 |
| `git config http.proxy` / `https.proxy` | 未设置 |
| `curl https://github.com` | `http_code=000`，15s 超时 |

判断：**不是 DNS、不是鉴权、也不是仓库权限问题，而是本机到 `github.com:443` 的出站连接被阻断**（沙箱外重试结果一致）。处理方式属于维护者环境决策：切换可用网络、配置代理，或从另一台可联网机器推送；本次未修改任何 git 配置、未重试第三次、未强推。

## 5. 回滚预案

- npm 版本有问题：`npm deprecate dsh-agent-router@<version> "reason"`，修复后发布新补丁版本。
- 市场索引有问题：回退 `market/index.json` 并重新部署；必要时从 `versions` 移除问题版本。
- 标签/发布错误：删除远端 tag 需维护者确认；不要强推 `main`。
- 插件运行异常：在 DSH 插件页禁用，或将 Profile 中的 `agent-router` patch 回退到上一版本配置。
