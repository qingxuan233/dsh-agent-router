# 发布清单（Release Checklist）

> 适用范围：`dsh-agent-router` 的版本发布与官方插件市场收录。
> **对外发布（`npm publish`、市场索引上线）必须由维护者人工确认后执行。** 未确认前只做本地校验与产物生成。

## 0. 前置检查

- [ ] `main` 工作区干净，最近一次 CI 通过。
- [ ] 明确版本号（SemVer）：修复 `patch`、兼容新增 `minor`、破坏性变更 `major`；预发布用 `-rc.N`。
- [ ] 确认 DSH 兼容范围与 `package.json` 的 `engines.dsh`、`dsh.compatibility.dshReleases` 一致。

## 1. 版本与文案

- [ ] 更新版本：`npm version <x.y.z> --no-git-tag-version`（手工或本地提交，不自动打 tag）。
- [ ] 同步 `README*.md`、`docs/` 中的版本与能力描述。
- [ ] 检查 `locale/en.json`、`locale/zh.json` 的 `meta.title` / `meta.description`：
      市场索引会直接使用这两份文案。
- [ ] 若有新工具/RPC/配置项，同步 `dshhub.capabilities`、`dshhub.permissions` 与 README。

## 2. 本地构建与测试

```bash
npm run build:client   # 只有改动 client/src/ 时需要
npm run verify         # 清单、Schema、locale、Typert 三方一致、语法
npm test               # 单元测试
npm run smoke:dsh      # 真实 DSH 临时 profile 加载
```

- [ ] `client.js` 与 `client/src/` 同步（`verify` 会校验漂移）。
- [ ] `npm test` 全绿。
- [ ] `smoke:dsh` 输出 `smoke-dsh: OK`。

> CI 与发布 workflow 复用 `prepublishOnly`（`verify` → `test` → `release:check`）；`smoke:dsh` 单独执行。

## 3. 市场索引（独立 `index.json`）

```bash
npm run market:index
npm run release:check
```

- [ ] `market/index.json` 的 `format` 为 `1`，`plugins[0].name` 为 `dsh-agent-router`。
- [ ] 新版本已写入 `versions`，旧版本保留，`publishTimestamp` 未被重写（重复生成应幂等）。
- [ ] `versions[].engines.dsh` 与 `package.json` 的 `engines.dsh` 一致。
- [ ] `market/icons/dsh-agent-router.svg` 存在且不超过 32 KiB。
- [ ] 评审 `git diff market/`：只应出现预期的新版本与图标变更。

发布静态目录时，将 `market/` 原样部署（`index.json` 与 `icons/` 同级），通过 HTTPS 提供，
然后在 DSH 的 **Plugins → Discover → Add index source** 中填写索引 URL。

## 4. 打包校验

```bash
npm run release:check
npm pack --dry-run --json
npm pack            # 需要本地安装验证时
```

- [ ] 只产生一个 tarball，文件名包含当前版本。
- [ ] 必需文件齐全：`index.js`、`client.js`、`cordis.patch.yml`、`lib/**`、`locale/**`、`icon.svg`、`LICENSE`。
- [ ] 不包含 `test/`、`market/`、`.github/`；`scripts/` 仅允许 `profile-maintenance.mjs`。
- [ ] tarball 体积不超过 5 MiB（当前约 170 KiB）。

可选：用 tarball 在临时 profile 中安装并打开插件详情页，确认 Settings 页与 RPC 正常。

## 5. 对外发布（tag 驱动，Trusted Publishing）

发布由 tag 触发 `.github/workflows/release.yml`，使用 npm Trusted Publishing（GitHub OIDC）。
仓库与 CI 配置中**不保存任何 npm token**；`id-token: write` 只授予该 workflow。

### 5.1 npmjs.com 一次性绑定（维护者账号侧）

1. 包必须已存在于 npm（首次发布的 bootstrap 见第 4 点）。
2. 打开 `https://www.npmjs.com/package/dsh-agent-router` → **Settings** → **Trusted publishing** → **GitHub Actions**，填写：
   - Organization or user: `qingxuan233`
   - Repository: `dsh-agent-router`
   - Workflow filename: `release.yml`（必须与 `.github/workflows/release.yml` 完全一致）
   - Environment: 留空；若仓库启用了受保护环境，则填写该环境名，并在 workflow 中引用同一 environment。
3. 保存后无需创建 `NPM_TOKEN` secret；GitHub Actions 的短时 OIDC token 由 npm 校验。
4. **首次发布 bootstrap（仅一次）**：包尚不存在时无法绑定 Trusted Publishing，需在一台维护者机器上执行交互式 `npm login` + `npm publish`（2FA），或在 npm 网页创建包后再绑定。bootstrap 完成后删除本地 token，后续全部走 OIDC。

### 5.2 Tag 约定

- 格式：`v<package.json version>`，例如 `v1.9.0`；workflow 会校验 tag 与版本一致，不一致直接失败。
- 推荐 annotated/signed tag：`git tag -a v1.9.0 -m "v1.9.0"`。
- 不移动、不复用已推送的 tag；发布失败时按 5.4 处理。

### 5.3 发布前检查（与第 0–4 节同一份清单）

- [ ] 第 0–4 节全部完成：版本、文案、`market/index.json`、四道门禁、tarball 校验。
- [ ] `main` 已推送到远端且 CI 通过；工作区干净。
- [ ] 本地 `npm run verify && npm test && npm run release:check && npm run smoke:dsh` 全绿。
- [ ] 确认 `prepublishOnly` 仍为 `verify && test && release:check`；发布 workflow 直接复用它，不重复执行。

触发：

```bash
git tag -a v1.9.0 -m "v1.9.0"
git push origin v1.9.0
```

### 5.2.1 分发通道（dist-tag）

发布 workflow 根据 tag 自动选择 npm dist-tag，避免预发布版本覆盖 `latest`：

| tag 形式 | dist-tag | 用途 |
|---|---|---|
| `v1.10.0` | `latest` | 稳定版，默认安装通道 |
| `v1.10.0-next.1` | `next` | 候选版，功能基本冻结，等待验证 |
| `v1.10.0-alpha.1` | `alpha` | 早期预览，可能随时变更 |

安装对应通道：

```bash
npm install dsh-agent-router@latest
npm install dsh-agent-router@next
npm install dsh-agent-router@alpha
```

`latest` 只会指向没有预发布后缀的版本；预发布版本必须带 `-next.N` / `-alpha.N`。workflow 会校验 tag 与 `package.json` 版本完全一致。

### 5.4 失败与回滚

- **workflow 在 publish 前失败**（tag 不匹配、smoke 失败）：修复后提升 patch 版本并重新打 tag；只有在确认 npm 上不存在该版本且维护者明确同意时，才删除远端 tag 后重打，且不要强推 `main`。
- **publish 失败**：查看 Actions 日志；常见原因是 npm 侧未绑定 trusted publisher、workflow 文件名不一致、npm CLI 过旧。修复绑定或 workflow 后，发布新的 patch 版本。
- **publish 成功但校验步骤失败**：先用 `npm view dsh-agent-router@x.y.z version dist.tarball` 核实，不要重复发布同一版本。
- **版本内容有问题**：`npm deprecate dsh-agent-router@x.y.z "reason"`，随后发布修复版本；unpublish 仅在 npm 政策允许且维护者确认时使用。
- **市场索引有问题**：回退 `market/index.json` 并重新部署；必要时从 `versions` 移除问题版本。
- **插件运行异常**：在 DSH 插件页禁用，或回退 profile 配置；不要依赖删除 tag 来回滚已发布版本。

### 5.5 发布后核验

- [ ] `npm view dsh-agent-router version dist.tarball dist.attestations`
- [ ] npm 包页面显示 Provenance / Trusted publishing 标记。
- [ ] 用全新 DSH profile 从 npm 安装一次，确认插件可加载、四个工具可调用。
- [ ] 部署/更新 `market/index.json` 与 `icons/`，在 Discover 中确认可见且可安装。

> 当前阶段仅完成本地部分；以上发布动作默认暂停，等待维护者确认。

## 6. 回滚

回滚与失败处理统一见 5.4，本文档是唯一发布清单，不再维护第二份清单。

## 7. 校验脚本职责

| 脚本 | 职责 |
|---|---|
| `scripts/verify-manifest.mjs` | 包清单、exports、locale、图标、Config Schema、Typert 三方一致、全部 JS 语法 |
| `scripts/verify-release.mjs` | 版本 SemVer、市场索引与 package 对齐、图标限制、`npm pack` 文件与体积 |
| `scripts/generate-market-index.mjs` | 生成 `market/index.json` 并同步图标，保留历史版本与时间戳 |
| `scripts/smoke-dsh.mjs` | 真实 DSH 临时 profile 加载冒烟 |
| `.github/workflows/ci.yml` | push/PR 四道门禁（Ubuntu + Windows） |
| `.github/workflows/release.yml` | tag 驱动的 Trusted Publishing（OIDC），复用 `prepublishOnly` 校验链 |
