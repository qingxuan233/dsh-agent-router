/**
 * Local agent CLI detection and configured model discovery.
 * @module dsh-agent-router/lib/cli/discover
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

import { findOnPath, safeReadJson, safeReadJsonc, safeReadText } from './shared.js'

export const SUPPORTED_CLIS = ['claude', 'codex', 'gemini', 'opencode', 'antigravity']

/** Backend id -> executable name when they differ (Antigravity ships as `agy`). */
export const CLI_BINARIES = Object.freeze({
  antigravity: 'agy',
})

export function cliBinaryName(backend) {
  return CLI_BINARIES[backend] || backend
}

/**
 * Probe which supported local CLIs are currently installed.
 * @returns {Record<string, { installed: boolean, path: string|null }>}
 */
export function probeLocalClis() {
  const result = {}
  for (const name of SUPPORTED_CLIS) {
    const path = findOnPath(cliBinaryName(name))
    result[name] = { installed: path !== null, path }
  }
  return result
}

/**
 * Discover each local CLI's configured default model and available model IDs
 * from local config files (without exposing credentials or API keys).
 * @param {string} [home]
 */
export function discoverCliModels(home = homedir()) {
  const out = {
    claude: { defaultModel: null, models: [] },
    codex: { defaultModel: null, providers: [], models: [] },
    gemini: { defaultModel: null, models: [] },
    opencode: { defaultModel: null, models: [] },
    antigravity: { defaultModel: null, models: [] },
  }

  // 1. Claude Code (~/.claude/settings.json or CLAUDE_CONFIG_DIR)
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')
  const claudeCfg = safeReadJson(join(claudeDir, 'settings.json'))
  if (claudeCfg && typeof claudeCfg === 'object') {
    const seen = new Set()
    const pushClaude = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.claude.models.push(m.trim())
      }
    }
    if (typeof claudeCfg.model === 'string') {
      out.claude.defaultModel = claudeCfg.model
      pushClaude(claudeCfg.model)
    }
    const env = claudeCfg.env && typeof claudeCfg.env === 'object' ? claudeCfg.env : {}
    if (typeof env.EASYCLIPROXY_CLAUDE_CODE_MODEL_SETTINGS === 'string') {
      try {
        const list = JSON.parse(env.EASYCLIPROXY_CLAUDE_CODE_MODEL_SETTINGS)
        if (Array.isArray(list)) list.forEach(pushClaude)
      } catch {}
    }
    if (claudeCfg.modelSettings && typeof claudeCfg.modelSettings === 'object') {
      Object.keys(claudeCfg.modelSettings).forEach(pushClaude)
    }
    for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL']) {
      if (typeof env[k] === 'string') pushClaude(env[k])
    }
    for (const alias of ['opus', 'sonnet', 'haiku']) pushClaude(alias)
  }

  // 2. Codex (~/.codex/config.toml or CODEX_HOME + cpa-gui-model-catalog.json / models_cache.json)
  const codexDir = process.env.CODEX_HOME || join(home, '.codex')
  const codexToml = safeReadText(join(codexDir, 'config.toml'))
  if (codexToml) {
    const seen = new Set()
    const pushCodex = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.codex.models.push(m.trim())
      }
    }
    const defModel = codexToml.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1]
    const defProv = codexToml.match(/^\s*model_provider\s*=\s*"([^"]+)"/m)?.[1]
    if (defModel) {
      out.codex.defaultModel = defProv ? `${defProv}/${defModel}` : defModel
      pushCodex(defModel)
    }
    const provMatches = codexToml.matchAll(/^\s*\[model_providers\.([A-Za-z0-9_-]+)\]/gm)
    for (const m of provMatches) {
      if (!out.codex.providers.includes(m[1])) out.codex.providers.push(m[1])
    }
    for (const file of ['cpa-gui-model-catalog.json', 'models_cache.json']) {
      const cat = safeReadJson(join(codexDir, file))
      const list = Array.isArray(cat?.models) ? cat.models : []
      for (const item of list.slice(0, 40)) {
        const slug = item?.slug || item?.id
        if (typeof slug === 'string') pushCodex(slug)
      }
    }
  }

  // 3. Gemini CLI (~/.gemini/settings.json or GEMINI_CLI_HOME)
  const geminiDir = process.env.GEMINI_CLI_HOME ? join(process.env.GEMINI_CLI_HOME, '.gemini') : join(home, '.gemini')
  const geminiCfg = safeReadJson(join(geminiDir, 'settings.json'))
  if (geminiCfg && typeof geminiCfg === 'object') {
    const seen = new Set()
    const pushGemini = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.gemini.models.push(m.trim())
      }
    }
    if (typeof geminiCfg.model === 'string') {
      out.gemini.defaultModel = geminiCfg.model
      pushGemini(geminiCfg.model)
    }
    for (const alias of ['auto', 'pro', 'flash', 'flash-lite']) pushGemini(alias)
  }

  // 4. OpenCode (OPENCODE_CONFIG, XDG_CONFIG_HOME/opencode/opencode.json[c], ~/.config/opencode/opencode.json[c])
  const ocCandidates = [
    process.env.OPENCODE_CONFIG,
    process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'opencode', 'opencode.jsonc') : null,
    process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json') : null,
    join(home, '.config', 'opencode', 'opencode.jsonc'),
    join(home, '.config', 'opencode', 'opencode.json'),
  ].filter(Boolean)
  let ocCfg = null
  for (const p of ocCandidates) {
    ocCfg = p.endsWith('.jsonc') ? safeReadJsonc(p) : (safeReadJson(p) || safeReadJsonc(p))
    if (ocCfg && typeof ocCfg === 'object') break
  }
  if (ocCfg && typeof ocCfg === 'object') {
    const seen = new Set()
    const pushOc = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.opencode.models.push(m.trim())
      }
    }
    if (typeof ocCfg.model === 'string') {
      out.opencode.defaultModel = ocCfg.model
      pushOc(ocCfg.model)
    }
    if (ocCfg.provider && typeof ocCfg.provider === 'object') {
      for (const [provId, prov] of Object.entries(ocCfg.provider)) {
        if (!prov || typeof prov !== 'object' || !prov.models || typeof prov.models !== 'object') continue
        for (const modelId of Object.keys(prov.models)) {
          pushOc(`${provId}/${modelId}`)
        }
      }
    }
  }

  // 5. Antigravity CLI (~/.gemini/antigravity-cli/settings.json)
  const agCfg = safeReadJson(join(home, '.gemini', 'antigravity-cli', 'settings.json'))
  if (agCfg && typeof agCfg === 'object') {
    const seen = new Set()
    const pushAg = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.antigravity.models.push(m.trim())
      }
    }
    if (typeof agCfg.model === 'string') {
      out.antigravity.defaultModel = agCfg.model
      pushAg(agCfg.model)
    }
    const custom = agCfg.customModelsConfig?.customModels
    if (custom && typeof custom === 'object') {
      for (const [key, value] of Object.entries(custom)) {
        pushAg(value?.modelId || value?.modelName || key)
      }
    }
  }

  return out
}
