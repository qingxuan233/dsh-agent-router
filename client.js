// client.js — browser UI for dsh-agent-router inside DSH Plugin Detail & Config views.
// Zero build dependencies: uses window.__ModuleLoader__, React, and DSH theme CSS tokens.

window.__ModuleLoader__.load({
  id: 'dsh-agent-router',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const PACKAGE = 'dsh-agent-router'
    const ROW_ID = 'agent-router'
    const SLOT_KEY = PACKAGE + '#' + ROW_ID
    const TIERS = ['T1', 'T2', 'T3', 'T4']
    const CLI_BACKENDS = ['claude', 'codex', 'gemini', 'opencode']
    const PREFER_OPTIONS = ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode']

    function describe(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function descriptorsFor(pkg, endpoints) {
      const argsCodec = () => ({
        mode: 'strict',
        typeSymbol: pkg + '/typert#EndpointArgs',
        create: () => ({
          parse(value) {
            if (value === null || typeof value !== 'object' || Array.isArray(value)) {
              throw new TypeError(pkg + ': endpoint args must be a plain object')
            }
            return value
          },
        }),
      })
      return endpoints.map((name) => ({
        id: pkg + '#' + pkg + '/' + name,
        service: pkg,
        namespace: pkg,
        method: name,
        invocation: { kind: 'direct' },
        parameters: [{ name: 'args', wire: 'args', source: 'json', codec: argsCodec() }],
        result: { mode: 'src-json' },
      }))
    }

    function unwrapRemoteResult(res) {
      if (!res || typeof res !== 'object' || typeof res.ok !== 'boolean') return res
      if (res.ok === true && 'value' in res) return res.value
      if (res.ok === false && res.error && typeof res.error === 'object') {
        const failure = res.error
        const err = new Error('remote ' + (failure.code || 'unknown') + (failure.message ? ': ' + failure.message : ''))
        err.code = failure.code
        throw err
      }
      return res
    }

    const DICT_EN = {
      section_title: 'Difficulty Routing & Multi-Agent Config',
      section_subtitle: 'Configure T1-T4 model routing chains, failure escalation, and local CLI priorities. Saves take effect immediately.',
      refresh: 'Refresh',
      loading: 'Loading router configuration…',
      load_error: 'Failed to load router state: {error}',
      remote_unavailable: 'Remote RPC service is unavailable in this deployment.',
      endpoint_missing: 'Router RPC endpoint is not mounted yet. Restart DSH if you just installed this plugin.',
      cli_status_title: 'Local Agent CLIs',
      cli_installed: 'Installed',
      cli_missing: 'Not found',
      stats_title: 'Routing Ledger',
      stats_line: 'Total: {total} · Succeeded: {succeeded} · Failed: {failed} · Escalated: {escalated}',
      cooldowns_title: 'Circuit-Breaker Cooldowns',
      cooldowns_none: 'All routes healthy (no active cooldowns)',
      clear_cooldowns: 'Clear cooldowns',
      cooldown_item: '{key} ({sec}s left): {reason}',
      global_title: 'Global Policy',
      prefer_backend: 'Default backend preference',
      auto_escalate: 'Auto-escalate on tier failure (T1 → T2 → T3)',
      budget_guard: 'Budget guard via dsh-cost-meter (prefer low-cost/CLI near limit)',
      peak_avoidance: 'Avoid DeepSeek-family routes during 2x peak pricing hours',
      cost_meter_title: 'dsh-cost-meter Link',
      cost_today: 'Today: {sym}{today}',
      cost_budget: 'Budget: {sym}{used} / {sym}{amount} ({pct}%)',
      cost_peak_on: 'Peak 2x active',
      cost_peak_off: 'Off-peak',
      cooldown_sec: 'Cooldown duration (sec)',
      timeout_sec: 'CLI timeout (sec)',
      tier_section_title: 'Difficulty Tier Routing Matrix (T1–T4)',
      tier_T1_name: 'T1 · Light / Search',
      tier_T2_name: 'T2 · Standard / Code',
      tier_T3_name: 'T3 · Hard / Architecture',
      tier_T4_name: 'T4 · Review / Audit',
      tier_prefer: 'Tier backend preference',
      tier_escalate: 'Escalate on failure to',
      escalate_none: 'None (top tier)',
      dsh_routes_title: 'DSH Native Model Chain (ordered by priority)',
      dsh_routes_empty: 'No DSH models configured for this tier.',
      cli_routes_title: 'Local CLI Chain (ordered by priority)',
      cli_routes_empty: 'No CLI backends configured for this tier.',
      add_dsh_title: 'Add DSH model route',
      add_cli_title: 'Add local CLI route',
      cli_catalog_pick: 'Pick from local {backend} config (optional)…',
      cli_inherits_default: 'inherits CLI default ({model})',
      provider_placeholder: 'provider (e.g. open-design)',
      model_placeholder: 'model id',
      effort_placeholder: 'effort (optional)',
      note_placeholder: 'purpose note (optional)',
      catalog_pick: 'Pick from live DSH catalog…',
      add_btn: 'Add',
      move_up: '↑',
      move_down: '↓',
      remove: 'Remove',
      save: 'Save Configuration',
      saving: 'Saving…',
      discard: 'Discard Changes',
      reset_defaults: 'Reset to Defaults',
      saved_ok: 'Saved & applied immediately ({at})',
      reset_ok: 'Restored default routing rules ({at})',
      save_err: 'Save failed: {error}',
      override_badge: 'Custom UI override active',
      default_badge: 'Using defaults / cordis.patch.yml',
      prefer_auto: 'auto (smart balance)',
      prefer_dsh: 'dsh (native subagents first)',
      prefer_cli: 'cli (local CLIs first)',
      prefer_named: '{name} (pin this CLI)',
    }

    const DICT_ZH = {
      section_title: '难度分级与多智能体路由配置',
      section_subtitle: '按 T1–T4 任务难度维护 DSH 模型链、本地 CLI 优先级、熔断冷却与失败升阶，保存后立即生效。',
      refresh: '刷新状态',
      loading: '正在加载路由器配置…',
      load_error: '加载路由状态失败：{error}',
      remote_unavailable: '当前环境未挂载 Remote RPC 服务。',
      endpoint_missing: '路由器 RPC 接口尚未挂载（若刚安装本插件，请重启 DSH 生效）。',
      cli_status_title: '本机 Agent CLI 探测',
      cli_installed: '已安装',
      cli_missing: '未检测到',
      stats_title: '调度账本统计',
      stats_line: '总计: {total} · 成功: {succeeded} · 失败: {failed} · 自动升阶: {escalated}',
      cooldowns_title: '熔断冷却状态',
      cooldowns_none: '全部路由健康（当前无冷却项）',
      clear_cooldowns: '清除全部冷却',
      cooldown_item: '{key}（剩余 {sec}s）：{reason}',
      global_title: '全局策略',
      prefer_backend: '默认执行端倾向',
      auto_escalate: '同档全部失败时自动升阶重试（T1 → T2 → T3）',
      budget_guard: '联动 dsh-cost-meter 预算告警：接近或超预算时优先低价/本地 CLI 路由',
      peak_avoidance: '联动峰谷计价：DeepSeek 2× 高峰时段优先非 DeepSeek / 本地 CLI',
      cost_meter_title: 'dsh-cost-meter 联动状态',
      cost_today: '今日费用：{sym}{today}',
      cost_budget: '预算进度：{sym}{used} / {sym}{amount}（{pct}%）',
      cost_peak_on: '当前高峰 2× 计费',
      cost_peak_off: '当前非高峰',
      cooldown_sec: '失败冷却时长（秒）',
      timeout_sec: '外部 CLI 超时（秒）',
      tier_section_title: '难度分级路由表（T1–T4）',
      tier_T1_name: 'T1 · 轻量检索/摘要',
      tier_T2_name: 'T2 · 标准编码/单测',
      tier_T3_name: 'T3 · 困难架构/排错',
      tier_T4_name: 'T4 · 异构审查/验收',
      tier_prefer: '本档执行端倾向',
      tier_escalate: '失败后升阶目标',
      escalate_none: '无（最高档）',
      dsh_routes_title: 'DSH 原生模型优先级列表（自上而下依次尝试）',
      dsh_routes_empty: '本档尚未配置 DSH 原生模型。',
      cli_routes_title: '本机 CLI 优先级列表（自上而下依次尝试）',
      cli_routes_empty: '本档尚未配置外部 CLI。',
      add_dsh_title: '添加 DSH 模型路由',
      add_cli_title: '添加本机 CLI 路由',
      cli_catalog_pick: '从本机 {backend} 配置中快速选模型（可空）…',
      cli_inherits_default: '未指定模型（继承 CLI 默认：{model}）',
      provider_placeholder: '提供方 (如 open-design)',
      model_placeholder: '模型 ID',
      effort_placeholder: '推理档位 (如 low/high，可空)',
      note_placeholder: '用途备注（可空）',
      catalog_pick: '从当前 DSH 已注册模型中快速选择…',
      add_btn: '添加',
      move_up: '上移',
      move_down: '下移',
      remove: '删除',
      save: '保存配置',
      saving: '正在保存…',
      discard: '放弃修改',
      reset_defaults: '恢复默认策略',
      saved_ok: '已保存并立即生效（{at}）',
      reset_ok: '已恢复默认路由策略（{at}）',
      save_err: '保存失败：{error}',
      override_badge: '已启用面板自定义配置',
      default_badge: '当前使用默认 / cordis.patch.yml 配置',
      prefer_auto: 'auto（智能均衡）',
      prefer_dsh: 'dsh（优先 DSH 原生子智能体）',
      prefer_cli: 'cli（优先本机外部 CLI）',
      prefer_named: '{name}（优先使用该 CLI）',
    }

    const CSS = `
.dar-wrap{display:flex;flex-direction:column;gap:12px;min-width:0;font-size:13px;color:var(--dsw-alias-label-primary);}
.dar-card{display:flex;flex-direction:column;gap:12px;padding:14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2,transparent);}
.dar-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap;}
.dar-title{margin:0;font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);}
.dar-sub{margin:2px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary);}
.dar-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.dar-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;}
.dar-box{padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover);display:flex;flex-direction:column;gap:6px;min-width:0;}
.dar-box-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);}
.dar-badges{display:flex;flex-wrap:wrap;gap:6px;}
.dar-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;border:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-3);}
.dar-badge.ok{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary);}
.dar-badge.off{color:var(--dsw-alias-label-tertiary);}
.dar-badge.warn{color:var(--dsw-alias-state-warn-primary,#d97706);border-color:var(--dsw-alias-state-warn-primary,#d97706);}
.dar-field{display:flex;flex-direction:column;gap:4px;min-width:0;}
.dar-label{font-size:12px;color:var(--dsw-alias-label-secondary);}
.dar-input,.dar-select{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;}
.dar-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:.5px solid var(--dsw-alias-border-l2);padding-bottom:8px;}
.dar-tab{appearance:none;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);padding:5px 12px;font:inherit;font-size:12px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;}
.dar-tab.active{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3);border-color:transparent;font-weight:600;}
.dar-list{display:flex;flex-direction:column;gap:6px;}
.dar-item{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);}
.dar-item-main{flex:1 1 220px;min-width:0;display:flex;flex-direction:column;gap:2px;}
.dar-item-name{font-size:12px;font-weight:600;overflow-wrap:anywhere;}
.dar-item-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;}
.dar-add-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px;align-items:center;}
.dar-btn{appearance:none;height:30px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;}
.dar-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}
.dar-btn:disabled{opacity:.45;cursor:default;}
.dar-btn.primary{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3);border-color:transparent;font-weight:500;}
.dar-btn.small{height:26px;padding:0 8px;font-size:11px;}
.dar-btn.danger{color:var(--dsw-alias-state-error-primary);}
.dar-msg-ok{font-size:12px;color:var(--dsw-alias-state-success-primary);}
.dar-msg-err{font-size:12px;color:var(--dsw-alias-state-error-primary);}
.dar-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;}
`

    function cloneConfig(cfg) {
      return JSON.parse(JSON.stringify(cfg))
    }

    function preferLabel(val, t) {
      if (val === 'auto') return t('prefer_auto')
      if (val === 'dsh') return t('prefer_dsh')
      if (val === 'cli') return t('prefer_cli')
      return t('prefer_named', { name: val })
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const disposeLocale = ctx.locale.register(PACKAGE, {
          zh: DICT_ZH,
          en: DICT_EN,
          ja: DICT_EN,
          de: DICT_EN,
          es: DICT_EN,
          fr: DICT_EN,
          pt: DICT_EN,
          ru: DICT_EN,
        })
        const t = ctx.locale.bind(PACKAGE)

        let mounting = null
        async function callRemote(method, args = {}) {
          const remote = ctx.get('remote')
          if (!remote || typeof remote.$mount !== 'function') {
            throw new Error(t('remote_unavailable'))
          }
          if (mounting === null) {
            mounting = remote.$mount({
              package: PACKAGE,
              descriptors: descriptorsFor(PACKAGE, ['getState', 'saveConfig', 'resetConfig', 'clearCooldowns']),
            }).catch((err) => {
              mounting = null
              throw err
            })
          }
          await mounting
          const ns = ctx.get('remote.' + PACKAGE) || remote[PACKAGE]
          if (!ns || typeof ns[method] !== 'function') {
            throw new Error(t('endpoint_missing'))
          }
          return unwrapRemoteResult(await ns[method](args))
        }

        function BundleConfigSection(props) {
          if (props?.view === 'summary') return null
          return h(RouterEditor, null)
        }

        function RouterEditor() {
          const [state, setState] = useState(null)
          const [draft, setDraft] = useState(null)
          const [loading, setLoading] = useState(true)
          const [saving, setSaving] = useState(false)
          const [error, setError] = useState(null)
          const [notice, setNotice] = useState(null)
          const [activeTier, setActiveTier] = useState('T1')

          // Add-form temporary states
          const [newDsh, setNewDsh] = useState({ provider: '', model: '', reasoningEffort: '', note: '' })
          const [newCli, setNewCli] = useState({ backend: 'claude', model: '', effort: '', note: '' })

          async function loadState(preserveDraft = false) {
            setLoading(true)
            setError(null)
            try {
              const data = await callRemote('getState', {})
              setState(data)
              if (!preserveDraft) setDraft(cloneConfig(data.config))
            } catch (err) {
              setError(t('load_error', { error: describe(err) }))
            } finally {
              setLoading(false)
            }
          }

          useEffect(() => {
            void loadState(false)
          }, [])

          const dirty = state && draft && JSON.stringify(state.config) !== JSON.stringify(draft)

          function updateTier(tier, updater) {
            setNotice(null)
            setDraft((prev) => {
              const next = cloneConfig(prev)
              next.tiers[tier] = updater(next.tiers[tier])
              return next
            })
          }

          function moveItem(list, idx, delta) {
            const target = idx + delta
            if (target < 0 || target >= list.length) return list
            const copy = list.slice()
            const [item] = copy.splice(idx, 1)
            copy.splice(target, 0, item)
            return copy
          }

          async function handleSave() {
            if (!draft) return
            setSaving(true)
            setError(null)
            setNotice(null)
            try {
              const res = await callRemote('saveConfig', { config: draft })
              setState((prev) => ({ ...prev, config: res.config, hasCustomOverride: true }))
              setDraft(cloneConfig(res.config))
              setNotice(t('saved_ok', { at: new Date().toLocaleTimeString() }))
            } catch (err) {
              setError(t('save_err', { error: describe(err) }))
            } finally {
              setSaving(false)
            }
          }

          async function handleResetDefaults() {
            setSaving(true)
            setError(null)
            setNotice(null)
            try {
              const res = await callRemote('resetConfig', {})
              setState((prev) => ({ ...prev, config: res.config, hasCustomOverride: false }))
              setDraft(cloneConfig(res.config))
              setNotice(t('reset_ok', { at: new Date().toLocaleTimeString() }))
            } catch (err) {
              setError(t('save_err', { error: describe(err) }))
            } finally {
              setSaving(false)
            }
          }

          async function handleClearCooldowns() {
            try {
              await callRemote('clearCooldowns', {})
              await loadState(true)
            } catch (err) {
              setError(describe(err))
            }
          }

          if (loading && !state) {
            return h('div', { className: 'dar-wrap' },
              h('style', null, CSS),
              h('div', { className: 'dar-card' }, h('p', { className: 'dar-sub' }, t('loading'))))
          }

          if (error && !state) {
            return h('div', { className: 'dar-wrap' },
              h('style', null, CSS),
              h('div', { className: 'dar-card' },
                h('div', { className: 'dar-head' },
                  h('h3', { className: 'dar-title' }, t('section_title')),
                  h('button', { type: 'button', className: 'dar-btn small', onClick: () => void loadState(false) }, t('refresh'))),
                h('p', { className: 'dar-msg-err' }, error)))
          }

          const tierCfg = draft?.tiers?.[activeTier] || { dsh: [], cli: [], preferBackend: 'auto', escalateTo: null }
          const catalog = Array.isArray(state?.catalog) ? state.catalog : []
          const clis = state?.localClis || {}
          const cliModels = state?.cliModels || {}
          const cooldowns = Array.isArray(state?.cooldowns) ? state.cooldowns : []
          const stats = state?.stats || { total: 0, succeeded: 0, failed: 0, escalated: 0 }

          const catalogOptions = []
          for (const p of catalog) {
            for (const m of p.models || []) {
              catalogOptions.push({
                key: p.id + '/' + m.id,
                provider: p.id,
                model: m.id,
                efforts: m.efforts || [],
              })
            }
          }

          const selectedCatalogModel = catalogOptions.find((x) => x.provider === newDsh.provider && x.model === newDsh.model)

          return h('section', { className: 'dar-wrap' },
            h('style', null, CSS),
            h('div', { className: 'dar-card' },
              // Header
              h('div', { className: 'dar-head' },
                h('div', null,
                  h('h3', { className: 'dar-title' }, t('section_title')),
                  h('p', { className: 'dar-sub' }, t('section_subtitle'))),
                h('div', { className: 'dar-row' },
                  h('span', { className: 'dar-badge ' + (state?.hasCustomOverride ? 'warn' : 'off') },
                    state?.hasCustomOverride ? t('override_badge') : t('default_badge')),
                  h('button', { type: 'button', className: 'dar-btn small', onClick: () => void loadState(Boolean(dirty)), disabled: loading }, t('refresh')))),

              // Health & Overview
              h('div', { className: 'dar-grid' },
                h('div', { className: 'dar-box' },
                  h('div', { className: 'dar-box-title' }, t('cli_status_title')),
                  h('div', { className: 'dar-badges' },
                    CLI_BACKENDS.map((name) => {
                      const info = clis[name]
                      const defM = cliModels[name]?.defaultModel
                      return h('span', { key: name, className: 'dar-badge ' + (info?.installed ? 'ok' : 'off') },
                        name + ': ' + (info?.installed ? t('cli_installed') : t('cli_missing')) + (defM ? ' · ' + defM : ''))
                    }))),
                h('div', { className: 'dar-box' },
                  h('div', { className: 'dar-box-title' }, t('stats_title')),
                  h('div', { className: 'dar-sub' }, t('stats_line', stats)),
                  h('div', { className: 'dar-row' },
                    h('span', { className: 'dar-box-title' }, t('cooldowns_title') + ':'),
                    cooldowns.length === 0
                      ? h('span', { className: 'dar-sub' }, t('cooldowns_none'))
                      : h('button', { type: 'button', className: 'dar-btn small', onClick: () => void handleClearCooldowns() }, t('clear_cooldowns'))),
                  cooldowns.length > 0
                    ? h('div', { className: 'dar-badges' },
                        cooldowns.map((c) => h('span', { key: c.key, className: 'dar-badge warn' },
                          t('cooldown_item', { key: c.key, sec: Math.ceil((c.remainingMs || 0) / 1000), reason: c.reason || '' }))))
                    : null,
                  state?.costMeter?.available
                    ? h('div', { className: 'dar-badges', style: { marginTop: '4px' } },
                        h('span', { className: 'dar-badge off' },
                          t('cost_today', { sym: state.costMeter.symbol || '$', today: Number(state.costMeter.todayCost || 0).toFixed(2) })),
                        state.costMeter.budget?.enabled
                          ? h('span', { className: 'dar-badge ' + (state.costMeter.budget.exhausted || state.costMeter.budget.nearLimit ? 'warn' : 'ok') },
                              t('cost_budget', {
                                sym: state.costMeter.symbol || '$',
                                used: Number(state.costMeter.budget.used || 0).toFixed(2),
                                amount: Number(state.costMeter.budget.amount || 0).toFixed(2),
                                pct: Math.round((state.costMeter.budget.ratio || 0) * 100),
                              }))
                          : null,
                        state.costMeter.peak?.enabled
                          ? h('span', { className: 'dar-badge ' + (state.costMeter.peak.isPeak ? 'warn' : 'ok') },
                              state.costMeter.peak.isPeak ? t('cost_peak_on') : t('cost_peak_off'))
                          : null)
                    : null)),

              // Global policy controls
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-box-title' }, t('global_title')),
                h('div', { className: 'dar-grid' },
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('prefer_backend')),
                    h('select', {
                      className: 'dar-select',
                      value: draft.preferBackend || 'auto',
                      onChange: (e) => {
                        setNotice(null)
                        setDraft({ ...draft, preferBackend: e.target.value })
                      },
                    }, PREFER_OPTIONS.map((opt) => h('option', { key: opt, value: opt }, preferLabel(opt, t))))),
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('cooldown_sec')),
                    h('input', {
                      className: 'dar-input',
                      type: 'number',
                      min: 5,
                      max: 3600,
                      value: Math.round((draft.cooldownMs || 180000) / 1000),
                      onChange: (e) => {
                        setNotice(null)
                        setDraft({ ...draft, cooldownMs: Math.max(5, Number(e.target.value || 180)) * 1000 })
                      },
                    })),
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('timeout_sec')),
                    h('input', {
                      className: 'dar-input',
                      type: 'number',
                      min: 10,
                      max: 1800,
                      value: Math.round((draft.defaultTimeoutMs || 300000) / 1000),
                      onChange: (e) => {
                        setNotice(null)
                        setDraft({ ...draft, defaultTimeoutMs: Math.max(10, Number(e.target.value || 300)) * 1000 })
                      },
                    }))),
                h('label', { className: 'dar-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.autoEscalate !== false,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, autoEscalate: e.target.checked })
                    },
                  }),
                  t('auto_escalate')),
                h('label', { className: 'dar-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.budgetGuard !== false,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, budgetGuard: e.target.checked })
                    },
                  }),
                  t('budget_guard')),
                h('label', { className: 'dar-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.peakAvoidance === true,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, peakAvoidance: e.target.checked })
                    },
                  }),
                  t('peak_avoidance'))),

              // Tier tabs & editor
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-box-title' }, t('tier_section_title')),
                h('div', { className: 'dar-tabs' },
                  TIERS.map((tier) => h('button', {
                    key: tier,
                    type: 'button',
                    className: 'dar-tab' + (activeTier === tier ? ' active' : ''),
                    onClick: () => setActiveTier(tier),
                  }, t('tier_' + tier + '_name')))),

                h('div', { className: 'dar-grid' },
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('tier_prefer')),
                    h('select', {
                      className: 'dar-select',
                      value: tierCfg.preferBackend || 'auto',
                      onChange: (e) => updateTier(activeTier, (cur) => ({ ...cur, preferBackend: e.target.value })),
                    }, PREFER_OPTIONS.map((opt) => h('option', { key: opt, value: opt }, preferLabel(opt, t))))),
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('tier_escalate')),
                    h('select', {
                      className: 'dar-select',
                      value: tierCfg.escalateTo || '',
                      onChange: (e) => updateTier(activeTier, (cur) => ({ ...cur, escalateTo: e.target.value || null })),
                    }, [
                      h('option', { key: 'none', value: '' }, t('escalate_none')),
                      ...TIERS.filter((x) => x !== activeTier).map((x) => h('option', { key: x, value: x }, x)),
                    ]))),

                // DSH routes list
                h('div', { className: 'dar-box-title' }, t('dsh_routes_title')),
                tierCfg.dsh.length === 0
                  ? h('p', { className: 'dar-sub' }, t('dsh_routes_empty'))
                  : h('div', { className: 'dar-list' },
                      tierCfg.dsh.map((item, idx) => h('div', { key: idx + ':' + item.provider + '/' + item.model, className: 'dar-item' },
                        h('div', { className: 'dar-item-main' },
                          h('span', { className: 'dar-item-name' }, (idx + 1) + '. ' + item.provider + '/' + item.model + (item.reasoningEffort ? ' · ' + item.reasoningEffort : '')),
                          item.note ? h('span', { className: 'dar-item-meta' }, item.note) : null),
                        h('div', { className: 'dar-row' },
                          h('button', {
                            type: 'button',
                            className: 'dar-btn small',
                            disabled: idx === 0,
                            onClick: () => updateTier(activeTier, (cur) => ({ ...cur, dsh: moveItem(cur.dsh, idx, -1) })),
                          }, t('move_up')),
                          h('button', {
                            type: 'button',
                            className: 'dar-btn small',
                            disabled: idx === tierCfg.dsh.length - 1,
                            onClick: () => updateTier(activeTier, (cur) => ({ ...cur, dsh: moveItem(cur.dsh, idx, 1) })),
                          }, t('move_down')),
                          h('button', {
                            type: 'button',
                            className: 'dar-btn small danger',
                            onClick: () => updateTier(activeTier, (cur) => ({ ...cur, dsh: cur.dsh.filter((_, i) => i !== idx) })),
                          }, t('remove')))))),

                // Add DSH model form
                h('div', { className: 'dar-label' }, t('add_dsh_title')),
                catalogOptions.length > 0
                  ? h('select', {
                      className: 'dar-select',
                      value: selectedCatalogModel ? selectedCatalogModel.key : '',
                      onChange: (e) => {
                        const hit = catalogOptions.find((x) => x.key === e.target.value)
                        if (hit) setNewDsh({ ...newDsh, provider: hit.provider, model: hit.model })
                      },
                    }, [
                      h('option', { key: 'pick', value: '' }, t('catalog_pick')),
                      ...catalogOptions.map((opt) => h('option', { key: opt.key, value: opt.key }, opt.key)),
                    ])
                  : null,
                h('div', { className: 'dar-add-row' },
                  h('input', {
                    className: 'dar-input',
                    placeholder: t('provider_placeholder'),
                    value: newDsh.provider,
                    onChange: (e) => setNewDsh({ ...newDsh, provider: e.target.value }),
                  }),
                  h('input', {
                    className: 'dar-input',
                    placeholder: t('model_placeholder'),
                    value: newDsh.model,
                    onChange: (e) => setNewDsh({ ...newDsh, model: e.target.value }),
                  }),
                  selectedCatalogModel && selectedCatalogModel.efforts.length > 0
                    ? h('select', {
                        className: 'dar-select',
                        value: newDsh.reasoningEffort,
                        onChange: (e) => setNewDsh({ ...newDsh, reasoningEffort: e.target.value }),
                      }, [
                        h('option', { key: 'def', value: '' }, t('effort_placeholder')),
                        ...selectedCatalogModel.efforts.map((ef) => h('option', { key: ef, value: ef }, ef)),
                      ])
                    : h('input', {
                        className: 'dar-input',
                        placeholder: t('effort_placeholder'),
                        value: newDsh.reasoningEffort,
                        onChange: (e) => setNewDsh({ ...newDsh, reasoningEffort: e.target.value }),
                      }),
                  h('input', {
                    className: 'dar-input',
                    placeholder: t('note_placeholder'),
                    value: newDsh.note,
                    onChange: (e) => setNewDsh({ ...newDsh, note: e.target.value }),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn',
                    disabled: !newDsh.provider.trim() || !newDsh.model.trim(),
                    onClick: () => {
                      const entry = {
                        provider: newDsh.provider.trim(),
                        model: newDsh.model.trim(),
                        ...(newDsh.reasoningEffort.trim() ? { reasoningEffort: newDsh.reasoningEffort.trim() } : {}),
                        ...(newDsh.note.trim() ? { note: newDsh.note.trim() } : {}),
                      }
                      updateTier(activeTier, (cur) => ({ ...cur, dsh: [...cur.dsh, entry] }))
                      setNewDsh({ provider: '', model: '', reasoningEffort: '', note: '' })
                    },
                  }, t('add_btn'))),

                // CLI routes list
                h('div', { className: 'dar-box-title', style: { marginTop: '6px' } }, t('cli_routes_title')),
                tierCfg.cli.length === 0
                  ? h('p', { className: 'dar-sub' }, t('cli_routes_empty'))
                  : h('div', { className: 'dar-list' },
                      tierCfg.cli.map((item, idx) => h('div', { key: idx + ':' + item.backend + ':' + (item.model || ''), className: 'dar-item' },
                        h('div', { className: 'dar-item-main' },
                          h('span', { className: 'dar-item-name' },
                            (idx + 1) + '. ' + item.backend + (item.model ? ' / ' + item.model : '') + (item.effort ? ' · ' + item.effort : '')),
                          !item.model && cliModels[item.backend]?.defaultModel
                            ? h('span', { className: 'dar-item-meta' }, t('cli_inherits_default', { model: cliModels[item.backend].defaultModel }))
                            : null,
                          item.note ? h('span', { className: 'dar-item-meta' }, item.note) : null),
                        h('div', { className: 'dar-row' },
                          h('button', {
                            type: 'button',
                            className: 'dar-btn small',
                            disabled: idx === 0,
                            onClick: () => updateTier(activeTier, (cur) => ({ ...cur, cli: moveItem(cur.cli, idx, -1) })),
                          }, t('move_up')),
                          h('button', {
                            type: 'button',
                            className: 'dar-btn small',
                            disabled: idx === tierCfg.cli.length - 1,
                            onClick: () => updateTier(activeTier, (cur) => ({ ...cur, cli: moveItem(cur.cli, idx, 1) })),
                          }, t('move_down')),
                          h('button', {
                            type: 'button',
                            className: 'dar-btn small danger',
                            onClick: () => updateTier(activeTier, (cur) => ({ ...cur, cli: cur.cli.filter((_, i) => i !== idx) })),
                          }, t('remove')))))),

                // Add CLI route form
                h('div', { className: 'dar-label' }, t('add_cli_title')),
                Array.isArray(cliModels[newCli.backend]?.models) && cliModels[newCli.backend].models.length > 0
                  ? h('select', {
                      className: 'dar-select',
                      value: cliModels[newCli.backend].models.includes(newCli.model) ? newCli.model : '',
                      onChange: (e) => setNewCli({ ...newCli, model: e.target.value }),
                    }, [
                      h('option', { key: 'pick-cli', value: '' }, t('cli_catalog_pick', { backend: newCli.backend })),
                      ...cliModels[newCli.backend].models.map((m) => h('option', { key: m, value: m }, m)),
                    ])
                  : null,
                h('div', { className: 'dar-add-row' },
                  h('select', {
                    className: 'dar-select',
                    value: newCli.backend,
                    onChange: (e) => setNewCli({ ...newCli, backend: e.target.value, model: '' }),
                  }, CLI_BACKENDS.map((b) => h('option', { key: b, value: b }, b))),
                  h('input', {
                    className: 'dar-input',
                    placeholder: t('model_placeholder'),
                    value: newCli.model,
                    onChange: (e) => setNewCli({ ...newCli, model: e.target.value }),
                  }),
                  h('input', {
                    className: 'dar-input',
                    placeholder: t('effort_placeholder'),
                    value: newCli.effort,
                    onChange: (e) => setNewCli({ ...newCli, effort: e.target.value }),
                  }),
                  h('input', {
                    className: 'dar-input',
                    placeholder: t('note_placeholder'),
                    value: newCli.note,
                    onChange: (e) => setNewCli({ ...newCli, note: e.target.value }),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn',
                    onClick: () => {
                      const entry = {
                        backend: newCli.backend,
                        ...(newCli.model.trim() ? { model: newCli.model.trim() } : {}),
                        ...(newCli.effort.trim() ? { effort: newCli.effort.trim() } : {}),
                        ...(newCli.note.trim() ? { note: newCli.note.trim() } : {}),
                      }
                      updateTier(activeTier, (cur) => ({ ...cur, cli: [...cur.cli, entry] }))
                      setNewCli({ backend: 'claude', model: '', effort: '', note: '' })
                    },
                  }, t('add_btn')))),

              // Save / Reset actions
              h('div', { className: 'dar-row' },
                h('button', {
                  type: 'button',
                  className: 'dar-btn primary',
                  disabled: saving || !dirty,
                  onClick: () => void handleSave(),
                }, saving ? t('saving') : t('save')),
                h('button', {
                  type: 'button',
                  className: 'dar-btn',
                  disabled: saving || !dirty,
                  onClick: () => {
                    setDraft(cloneConfig(state.config))
                    setNotice(null)
                    setError(null)
                  },
                }, t('discard')),
                h('button', {
                  type: 'button',
                  className: 'dar-btn danger',
                  disabled: saving,
                  onClick: () => void handleResetDefaults(),
                }, t('reset_defaults')),
                notice ? h('span', { className: 'dar-msg-ok' }, notice) : null,
                error ? h('span', { className: 'dar-msg-err' }, error) : null)))
        }

        function RowConfigSection(props) {
          if (props?.view === 'summary') return null
          return h(RouterEditor, null)
        }

        ctx.effect(() => disposeLocale, 'dsh-agent-router: client locale')
        ctx.effect(() => {
          const disposers = [
            ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
              name: 'plugins.bundle.config',
              key: PACKAGE,
              locale: PACKAGE,
            }, BundleConfigSection)),
            ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
              name: 'plugins.row.config',
              key: SLOT_KEY,
              locale: PACKAGE,
            }, RowConfigSection)),
          ]
          return () => {
            for (const dispose of disposers) dispose?.()
          }
        }, 'dsh-agent-router: plugin detail routing editor')
      },
    }
  },
})
