#!/usr/bin/env node
/**
 * Generate the standalone DSH plugin-market index (`format: 1`) under `market/`.
 *
 * - Localized title/description come from every `locale/*.json` meta field.
 * - The current `package.json` version is upserted into `versions`; existing
 *   versions and their `publishTimestamp` are preserved so regeneration is
 *   idempotent and history is not rewritten.
 * - `icon.svg` is copied to `market/icons/` next to `index.json`.
 *
 * Publish the whole `market/` directory to any static host. No network access.
 *
 * @module scripts/generate-market-index
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'))

const MARKET_DIR = join(root, 'market')
const INDEX_FILE = join(MARKET_DIR, 'index.json')
const ICON_SOURCE = join(root, 'icon.svg')
const ICON_TARGET = join(MARKET_DIR, 'icons', 'dsh-agent-router.svg')

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function parseSemver(version) {
  const [main, prerelease] = version.split('+')[0].split('-')
  return {
    numbers: main.split('.').map(Number),
    prerelease: prerelease ? prerelease.split('.') : [],
  }
}

/** Minimal SemVer precedence comparator (prerelease identifiers included). */
export function compareSemver(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  for (let i = 0; i < 3; i += 1) {
    if (left.numbers[i] !== right.numbers[i]) return left.numbers[i] - right.numbers[i]
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return right.prerelease.length - left.prerelease.length
  }
  const size = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < size; i += 1) {
    const l = left.prerelease[i]
    const r = right.prerelease[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    const ln = /^\d+$/.test(l)
    const rn = /^\d+$/.test(r)
    if (ln && rn && Number(l) !== Number(r)) return Number(l) - Number(r)
    if (ln !== rn) return ln ? -1 : 1
    if (l !== r) return l < r ? -1 : 1
  }
  return 0
}

function readExistingPlugin() {
  if (!existsSync(INDEX_FILE)) return null
  try {
    const index = readJson('market/index.json')
    return index?.plugins?.find(plugin => plugin?.name === readJson('package.json').name) || null
  } catch {
    return null
  }
}

function localizedMeta() {
  const title = {}
  const description = {}
  const localeDir = join(root, 'locale')
  for (const file of readdirSync(localeDir).filter(name => name.endsWith('.json')).sort()) {
    const loc = file.replace(/\.json$/, '')
    try {
      const meta = readJson(`locale/${file}`).meta
      if (typeof meta?.title === 'string') title[loc] = meta.title
      if (typeof meta?.description === 'string') description[loc] = meta.description
    } catch {
      // Skip malformed locale files; verify-manifest is the gate for those.
    }
  }
  return { title, description }
}

/**
 * Build the market index document from the package and locale metadata.
 * @returns {object}
 */
export function buildMarketIndex() {
  const pkg = readJson('package.json')
  if (!SEMVER.test(pkg.version)) throw new Error(`package.json version "${pkg.version}" is not valid SemVer`)
  if (!pkg.engines?.dsh) throw new Error('package.json engines.dsh is required for the market index')

  const { title, description } = localizedMeta()
  const existing = readExistingPlugin()
  const existingVersions = existing?.versions || []
  const previous = existingVersions.find(version => version?.version === pkg.version)
  const olderVersions = existingVersions.filter(
    version => version?.version !== pkg.version && SEMVER.test(version?.version || ''),
  )
  const publishTimestamp = previous?.publishTimestamp || Math.floor(Date.now() / 1000)

  const versions = [
    {
      version: pkg.version,
      publishTimestamp,
      source: { type: 'npm' },
      engines: { dsh: pkg.engines.dsh },
    },
    ...olderVersions.filter(version => version.version !== pkg.version),
  ].sort((a, b) => compareSemver(b.version, a.version))

  const repositoryUrl = String(pkg.repository?.url || '')
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')

  return {
    format: 1,
    title: { en: 'Multi-Agent Difficulty Router', zh: '多智能体难度路由器', ja: 'マルチエージェント難易度ルーター' },
    description: {
      en: 'Difficulty-based multi-agent routing for DeepSeek Harness, listed in the official plugin index format.',
      zh: '在 DeepSeek Harness 中按任务难度进行多智能体路由，使用官方插件索引格式发布。',
      ja: 'DeepSeek Harness でタスク難易度に応じたマルチエージェントルーティングを提供します。',
    },
    metadata: {
      categories: {
        orchestration: { title: { en: 'Orchestration', zh: '编排调度' } },
        'multi-agent': { title: { en: 'Multi-Agent', zh: '多智能体' } },
      },
      labels: {
        'model-routing': { title: { en: 'Model routing', zh: '模型路由' } },
        'local-cli': { title: { en: 'Local CLIs', zh: '本机 CLI' } },
        'cost-control': { title: { en: 'Cost control', zh: '成本控制' } },
      },
    },
    plugins: [
      {
        name: pkg.name,
        title,
        description,
        icon: 'icons/dsh-agent-router.svg',
        author: 'liwenzhi',
        homepage: pkg.homepage,
        repository: { url: repositoryUrl },
        metadata: {
          category: 'orchestration',
          labels: ['model-routing', 'local-cli', 'cost-control'],
        },
        versions,
      },
    ],
  }
}

function main() {
  if (!existsSync(ICON_SOURCE)) throw new Error('icon.svg is missing')
  mkdirSync(join(MARKET_DIR, 'icons'), { recursive: true })
  copyFileSync(ICON_SOURCE, ICON_TARGET)
  const index = buildMarketIndex()
  writeFileSync(INDEX_FILE, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  console.log(`generate-market-index: wrote market/index.json (${index.plugins[0].versions.length} version(s))`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
