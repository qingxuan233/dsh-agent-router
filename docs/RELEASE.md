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
- [ ] 不包含 `test/`、`scripts/`、`market/`、`.github/`。
- [ ] tarball 体积不超过 5 MiB（当前约 100 KiB）。

可选：用 tarball 在临时 profile 中安装并打开插件详情页，确认 Settings 页与 RPC 正常。

## 5. 对外发布（需人工确认后执行）

- [ ] 提交发布改动并合并到 `main`。
- [ ] 打 tag：`git tag vX.Y.Z && git push origin vX.Y.Z`。
- [ ] 触发发布：CI Trusted Publishing（OIDC）或人工 `npm publish`。
- [ ] 发布后核验：`npm view dsh-agent-router version`、`npm view dsh-agent-router dist.tarball`。
- [ ] 用全新 DSH profile 从 npm 安装一次，确认插件可加载、工具可调用。
- [ ] 部署/更新 `market/index.json` 与 `icons/`，在 Discover 中确认可见且可安装。

> 当前阶段仅完成本地部分；以上发布动作默认暂停，等待维护者确认。

## 6. 回滚

- npm 版本有问题：`npm deprecate dsh-agent-router@<version> "reason"`，修复后发布新补丁版本。
- 市场索引有问题：回退 `market/index.json` 并重新部署；必要时从 `versions` 移除问题版本。
- 标签/发布错误：删除远端 tag 需维护者确认；不要强推 `main`。
- 插件运行异常：在 DSH 插件页禁用，或将 Profile 中的 `agent-router` patch 行回退到上一版本配置。

## 7. 校验脚本职责

| 脚本 | 职责 |
|---|---|
| `scripts/verify-manifest.mjs` | 包清单、exports、locale、图标、Config Schema、Typert 三方一致、全部 JS 语法 |
| `scripts/verify-release.mjs` | 版本 SemVer、市场索引与 package 对齐、图标限制、`npm pack` 文件与体积 |
| `scripts/generate-market-index.mjs` | 生成 `market/index.json` 并同步图标，保留历史版本与时间戳 |
| `scripts/smoke-dsh.mjs` | 真实 DSH 临时 profile 加载冒烟 |
