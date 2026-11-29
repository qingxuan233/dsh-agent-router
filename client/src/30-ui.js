        function noticeWithWarnings(base, warnings) {
          if (!Array.isArray(warnings) || warnings.length === 0) return base
          const detail = warnings.slice(0, 3).join('；')
          return `${base} · ${t('auto_fixed', { count: warnings.length, detail })}`
        }

        function BundleConfigSection(props) {
          if (props?.view === 'summary') {
            return h(RouterSummary, null)
          }
          return h(RouterEditor, null)
        }

        function RouterSummary() {
          const [summary, setSummary] = useState(null)
          useEffect(() => {
            let alive = true
            callRemote('getState', {}).then((data) => {
              if (!alive || !data) return
              const clis = Object.values(data.localClis || {}).filter((x) => x?.installed).length
              setSummary(t('summary_line', {
                prefer: data.config?.preferBackend || 'auto',
                clis,
                totalClis: CLI_BACKENDS.length,
                total: data.stats?.total || 0,
              }))
            }).catch(() => {})
            return () => { alive = false }
          }, [])
          return summary ? h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, summary) : null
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
          const [newDsh, setNewDsh] = useState({ ...EMPTY_DSH_ROUTE_INPUT })
          const [newCli, setNewCli] = useState({ backend: 'claude', model: '', effort: '', note: '' })
          const [newTier, setNewTier] = useState({ name: '', template: 'blank' })
          const [testTask, setTestTask] = useState('')
          const [testing, setTesting] = useState(false)
          const [testResult, setTestResult] = useState(null)
          const [doctor, setDoctor] = useState(null)
          const [doctorLoading, setDoctorLoading] = useState(false)
          const [showRuns, setShowRuns] = useState(false)
          const [dragState, setDragState] = useState(null)
          const [importText, setImportText] = useState('')
          const [exportJson, setExportJson] = useState(null)
          const [updateInfo, setUpdateInfo] = useState(null)
          const [updateLoading, setUpdateLoading] = useState(false)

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

          const activeJobCount = Array.isArray(state?.activeJobs) ? state.activeJobs.length : 0
          useEffect(() => {
            if (!activeJobCount) return undefined
            let alive = true
            const timer = setInterval(() => {
              callRemote('getState', {}).then((data) => {
                if (alive && data) setState(data)
              }).catch(() => {})
            }, 1500)
            return () => {
              alive = false
              clearInterval(timer)
            }
          }, [activeJobCount])

          const dirty = state && draft && JSON.stringify(state.config) !== JSON.stringify(draft)
          const contractMatches = Boolean(state?.contract?.version) && state.contract.version === contractVersion()

          // Non-blocking update probe: only after the Host/Client contract matches.
          // Failures are kept inside the update panel and never block routing.
          useEffect(() => {
            if (!contractMatches) return undefined
            let alive = true
            setUpdateLoading(true)
            callRemote('checkUpdate', {})
              .then((res) => { if (alive) setUpdateInfo(res) })
              .catch((err) => { if (alive) setUpdateInfo({ ok: false, error: describe(err) }) })
              .finally(() => { if (alive) setUpdateLoading(false) })
            return () => { alive = false }
          }, [contractMatches])

          function updateTier(tier, updater) {
            setNotice(null)
            setDraft((prev) => {
              const next = cloneConfig(prev)
              next.tiers[tier] = updater(next.tiers[tier])
              return next
            })
          }

          function resetDrag() {
            setDragState(null)
          }

          function handleDragStart(list, event, index) {
            setDragState({ list, from: index, over: index })
            if (event?.dataTransfer) {
              event.dataTransfer.effectAllowed = 'move'
              try {
                event.dataTransfer.setData('text/plain', String(index))
              } catch {}
            }
          }

          function handleDragOver(list, event, index) {
            event.preventDefault()
            if (event?.dataTransfer) event.dataTransfer.dropEffect = 'move'
            setDragState((prev) => (
              prev && prev.list === list && prev.over !== index ? { ...prev, over: index } : prev
            ))
          }

          function handleDrop(list, event, index) {
            event.preventDefault()
            const current = dragState
            resetDrag()
            if (!current || current.list !== list || current.from === index) return
            updateTier(activeTierId, (cur) => ({
              ...cur,
              [list]: moveListItem(cur[list], current.from, index),
            }))
          }

          function handleAddDshRoute() {
            const route = normalizeDshRouteInput(newDsh)
            if (!route) return
            if (hasDshRoute(tierCfg.dsh, route)) {
              setError(t('route_duplicate'))
              return
            }
            setError(null)
            updateTier(activeTierId, (cur) => ({ ...cur, dsh: appendDshRoute(cur.dsh, route).list }))
            setNewDsh({ ...EMPTY_DSH_ROUTE_INPUT })
          }

          async function handleSave() {
            if (!draft) return
            const normalized = normalizeTierEntries(draft.tiers, { authoritative: true, baseTiers: draft.tiers })
            const tierProblems = [...normalized.issues, ...validateTierEntries(normalized.tiers)]
            if (tierProblems.length > 0) {
              setSaving(false)
              setNotice(null)
              setError(t('tier_validation_failed') + ' ' + tierProblems.join('；'))
              return
            }
            setSaving(true)
            setError(null)
            setNotice(null)
            try {
              const res = await callRemote('saveConfig', {
                config: { ...draft, tierLayout: 'custom', tiers: normalized.tiers },
              })
              setState((prev) => ({ ...prev, config: res.config, hasCustomOverride: true }))
              setDraft(cloneConfig(res.config))
              setNotice(noticeWithWarnings(t('saved_ok', { at: new Date().toLocaleTimeString() }), res.warnings))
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

          async function handleCancelRun(runId) {
            try {
              await callRemote('cancelRun', { runId })
              setNotice(t('job_cancelled', { runId }))
              await loadState(true)
            } catch (err) {
              setError(describe(err))
            }
          }

          async function handleImportLegacy() {
            setSaving(true)
            setError(null)
            try {
              const res = await callRemote('importLegacyConfig', {})
              if (res?.ok) {
                setNotice(noticeWithWarnings(t('import_legacy_ok'), res.warnings))
                await loadState(false)
              }
            } catch (err) {
              setError(describe(err))
            } finally {
              setSaving(false)
            }
          }

          async function handleApplyPreset(name) {
            setSaving(true)
            setError(null)
            setNotice(null)
            try {
              const res = await callRemote('applyPreset', { preset: name })
              if (res?.ok) {
                setNotice(noticeWithWarnings(t('preset_applied', { name: t('preset_' + name) }), res.warnings))
                await loadState(false)
              }
            } catch (err) {
              setError(describe(err))
            } finally {
              setSaving(false)
            }
          }

          async function handleExportConfig() {
            setError(null)
            setNotice(null)
            try {
              const payload = await callRemote('exportConfig', {})
              setExportJson(JSON.stringify(payload, null, 2))
              setNotice(t('export_ready'))
            } catch (err) {
              setError(describe(err))
            }
          }

          async function handleImportConfig() {
            const text = importText.trim()
            if (!text) {
              setError(t('import_empty'))
              return
            }
            setSaving(true)
            setError(null)
            setNotice(null)
            try {
              const parsed = JSON.parse(text)
              const res = await callRemote('importConfig', { payload: parsed })
              if (res?.ok) {
                setImportText('')
                setExportJson(null)
                setNotice(noticeWithWarnings(t('import_applied'), res.warnings))
                await loadState(false)
              }
            } catch (err) {
              setError(describe(err))
            } finally {
              setSaving(false)
            }
          }

          function tierDisplayName(tiers, id) {
            const entry = tiers?.[id]
            return entry?.name || entry?.label || t('tier_' + id + '_name') || id
          }

          function handleApplyTierLayout(key) {
            if (!draft) return
            const preset = TIER_LAYOUT_PRESETS[key]
            if (!preset) return
            const label = t('tier_layout_' + key)
            if (typeof window !== 'undefined' && typeof window.confirm === 'function'
              && !window.confirm(t('tier_layout_confirm', { name: label }))) return
            setDraft((prev) => {
              const next = cloneConfig(prev)
              next.tiers = applyTierLayoutPreset(next.tiers, key)
              next.tierLayout = 'custom'
              return next
            })
            setActiveTier(preset.tiers[0]?.id || '')
            setNotice(t('tier_layout_applied', { name: label }))
            setError(null)
          }

          function nextTierDraftId(tiers) {
            let index = 1
            while (tiers && tiers['T' + index]) index += 1
            return 'T' + index
          }

          function handleAddTier() {
            if (!draft) return
            const name = newTier.name.trim()
            if (!name) {
              setError(t('tier_validation_failed'))
              return
            }
            const newId = nextTierDraftId(draft.tiers)
            setDraft((prev) => {
              const next = cloneConfig(prev)
              const tiers = next.tiers || {}
              const id = newId
              const review = newTier.template === 'review'
              const normals = sortedNormalTiers(tiers)
              const seedId = newTier.template === 'light'
                ? normals[0]?.[0]
                : (newTier.template === 'standard'
                  ? normals[Math.floor(normals.length / 2)]?.[0]
                  : normals[normals.length - 1]?.[0])
              const seed = (seedId && tiers[seedId]) || normals[normals.length - 1]?.[1] || null
              const top = review ? { minScore: null, lastId: null, narrowLastTo: null } : nextTopRange(tiers)
              if (top.narrowLastTo !== null) {
                tiers[top.lastId].maxScore = top.narrowLastTo
              }
              const minScore = top.minScore
              const lastId = top.lastId
              tiers[id] = {
                name,
                description: '',
                role: review ? 'review' : 'normal',
                minScore,
                maxScore: null,
                preferBackend: seed?.preferBackend || 'auto',
                escalateTo: null,
                dsh: seed ? JSON.parse(JSON.stringify(seed.dsh || [])) : [],
                cli: seed ? JSON.parse(JSON.stringify(seed.cli || [])) : [],
              }
              if (!review && lastId) {
                tiers[lastId].escalateTo = id
              }
              next.tierLayout = 'custom'
              return next
            })
            setActiveTier(newId)
            setNewTier({ name: '', template: 'blank' })
            setError(null)
          }

          function handleRemoveTier(id) {
            if (!draft || !draft.tiers?.[id]) return
            const name = tierDisplayName(draft.tiers, id)
            if (typeof window !== 'undefined' && typeof window.confirm === 'function'
              && !window.confirm(t('tier_remove_confirm', { name }))) return
            const entry = draft.tiers[id]
            if (entry.role !== 'review' && sortedNormalTiers(draft.tiers).filter(([tierId]) => tierId !== id).length === 0) {
              setError(t('tier_remove_last_error'))
              return
            }
            setDraft((prev) => {
              const next = cloneConfig(prev)
              const fallback = entry.escalateTo && entry.escalateTo !== id && next.tiers[entry.escalateTo]
                ? entry.escalateTo
                : null
              delete next.tiers[id]
              for (const [tierId, tier] of Object.entries(next.tiers)) {
                if (tier.escalateTo === id) {
                  tier.escalateTo = fallback && fallback !== tierId ? fallback : nextNormalTier(tierId, next.tiers)
                }
              }
              next.tierLayout = 'custom'
              return next
            })
            if (activeTierId === id) setActiveTier('')
            setError(null)
          }

          function handleToggleReview(checked) {
            if (!draft || !activeTierId) return
            setDraft((prev) => {
              const next = cloneConfig(prev)
              const tier = next.tiers?.[activeTierId]
              if (!tier) return prev
              if (checked) {
                Object.assign(tier, { role: 'review', minScore: null, maxScore: null, escalateTo: null })
              } else {
                // A review tier has no score range. Give it the range after the
                // current highest normal tier instead of [0, ∞), which would
                // overlap every other tier and block saving.
                const top = nextTopRange(next.tiers, activeTierId)
                if (top.narrowLastTo !== null) next.tiers[top.lastId].maxScore = top.narrowLastTo
                Object.assign(tier, {
                  role: 'normal',
                  minScore: top.minScore,
                  maxScore: null,
                  escalateTo: null,
                })
                if (top.lastId) next.tiers[top.lastId].escalateTo = activeTierId
              }
              next.tierLayout = 'custom'
              return next
            })
            setError(null)
          }

          async function handleTestPlan() {
            if (!testTask.trim()) return
            setTesting(true)
            setError(null)
            try {
              const res = await callRemote('testPlan', { task: testTask.trim() })
              setTestResult(res)
            } catch (err) {
              setError(describe(err))
            } finally {
              setTesting(false)
            }
          }

          async function handleDiagnose() {
            setDoctorLoading(true)
            setError(null)
            setNotice(null)
            try {
              // Contract handshake: when the running Host predates this bundle,
              // skip the doomed `diagnose` call and use the getState fallback.
              if (contractOutdated) {
                const snapshot = await callRemote('getState', {})
                setDoctor(buildLegacyDoctorReport(snapshot))
                setNotice(t('doctor_host_outdated'))
                return
              }
              setDoctor(await callRemote('diagnose', {}))
            } catch (err) {
              const message = describe(err)
              const staleHost = /HTTP 404/.test(message) && message.includes('/diagnose')
              if (!staleHost) {
                setError(message)
                return
              }
              // The browser bundle can be newer than the running Host process.
              // Fall back to the legacy getState snapshot with an explicit hint.
              try {
                const snapshot = await callRemote('getState', {})
                setDoctor(buildLegacyDoctorReport(snapshot))
                setNotice(t('doctor_host_outdated'))
              } catch {
                setError(message)
              }
            } finally {
              setDoctorLoading(false)
            }
          }

          async function handleCheckUpdate(force) {
            setUpdateLoading(true)
            try {
              setUpdateInfo(await callRemote('checkUpdate', force ? { force: true } : {}))
            } catch (err) {
              setUpdateInfo({ ok: false, error: describe(err) })
            } finally {
              setUpdateLoading(false)
            }
          }

          async function handleCopyUpdateCommand() {
            const command = updateInfo?.updateCommand
            if (!command) return
            try {
              if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
                throw new Error('clipboard unavailable')
              }
              await navigator.clipboard.writeText(command)
              setError(null)
              setNotice(t('update_copied'))
            } catch (err) {
              setNotice(null)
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

          const tierEntries = draft ? sortTierEntries(draft.tiers) : []
          const activeTierId = tierEntries.some(([tierId]) => tierId === activeTier)
            ? activeTier
            : (tierEntries[0]?.[0] || '')
          const tierCfg = draft?.tiers?.[activeTierId] || { dsh: [], cli: [], preferBackend: 'auto', escalateTo: null }
          const expectedContract = contractVersion()
          const hostContract = state?.contract?.version || null
          const contractOutdated = Boolean(state) && hostContract !== expectedContract
          const catalog = Array.isArray(state?.catalog) ? state.catalog : []
          const clis = state?.localClis || {}
          const cliModels = state?.cliModels || {}
          const cooldowns = Array.isArray(state?.cooldowns) ? state.cooldowns : []
          const stats = state?.stats || { total: 0, succeeded: 0, running: 0, failed: 0, escalated: 0 }
          const recentRuns = Array.isArray(state?.recentRuns) ? state.recentRuns : []
          const activeJobs = Array.isArray(state?.activeJobs) ? state.activeJobs : []
          const subSel = state?.subagentModelSelection || { available: false, enabled: false, allowedModels: [] }
          const mountInfo = state?.mount || null
          const mountWarning = Boolean(mountInfo && (mountInfo.state === 'manual' || mountInfo.state === 'duplicate'))
          const detectedLocalProviders = Array.isArray(state?.localProvidersDetected) ? state.localProvidersDetected : []
          const configSource = state?.configSource || (state?.hasCustomOverride ? 'legacy-state' : 'default')
          const sourceLabel = configSource === 'profile-patch'
            ? t('config_src_profile')
            : (configSource === 'legacy-state' ? t('config_src_legacy') : t('config_src_default'))

          const catalogLookup = new Map()
          const catalogOptions = []
          for (const p of catalog) {
            const mset = new Set()
            for (const m of p.models || []) {
              mset.add(m.id)
              catalogOptions.push({
                key: p.id + '/' + m.id,
                provider: p.id,
                model: m.id,
                efforts: m.efforts || [],
              })
            }
            catalogLookup.set(p.id, mset)
          }

          function dshRouteStatus(item) {
            if (catalog.length > 0) {
              const provSet = catalogLookup.get(item.provider)
              if (!provSet || !provSet.has(item.model)) {
                return { kind: 'warn', text: t('route_missing_llm') }
              }
            }
            if (subSel.enabled) {
              const inList = (subSel.allowedModels || []).some((a) => a.provider === item.provider && a.model === item.model)
              if (!inList) return { kind: 'warn', text: t('route_blocked_allowlist') }
            }
            return { kind: 'ok', text: t('route_ok') }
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
                  h('span', { className: 'dar-badge ' + (configSource !== 'default' ? 'ok' : 'off') }, sourceLabel),
                  h('span', { className: 'dar-badge off' },
                    t('config_version_badge', { version: state?.config?.configVersion ?? 1 })),
                  updateInfo?.hasUpdate
                    ? h('span', { className: 'dar-badge warn' }, t('update_badge', { version: updateInfo.latestVersion }))
                    : null,
                  state?.hasLegacyOverride
                    ? h('button', {
                        type: 'button',
                        className: 'dar-btn small',
                        disabled: saving,
                        onClick: () => void handleImportLegacy(),
                      }, t('import_legacy_btn'))
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'dar-btn small',
                    onClick: () => {
                      setDraft(buildSmartDraftFromLive(draft, state))
                      setNotice(t('auto_fill_ok'))
                      setError(null)
                    },
                  }, t('auto_fill_btn')),
                  h('button', { type: 'button', className: 'dar-btn small', onClick: () => void loadState(Boolean(dirty)), disabled: loading }, t('refresh')))),

              contractOutdated
                ? h('div', { className: 'dar-box' },
                    h('span', { className: 'dar-badge warn' },
                      t('contract_mismatch', { host: hostContract || 'legacy', ui: expectedContract })))
                : null,

              subSel.available && !subSel.enabled
                ? h('div', { className: 'dar-box' },
                    h('span', { className: 'dar-badge warn' }, t('subagent_sel_warn')))
                : null,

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
                  h('div', { className: 'dar-sub' }, t('stats_line', { running: 0, ...stats })),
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
                    })),
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('max_concurrent_cli')),
                    h('input', {
                      className: 'dar-input',
                      type: 'number',
                      min: 1,
                      max: 16,
                      value: Number(draft.maxConcurrentCli || 3),
                      onChange: (e) => {
                        setNotice(null)
                        setDraft({ ...draft, maxConcurrentCli: Math.max(1, Math.min(16, Number(e.target.value || 3))) })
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
                    checked: draft.adaptiveRanking !== false,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, adaptiveRanking: e.target.checked })
                    },
                  }),
                  t('adaptive_ranking')),
                h('label', { className: 'dar-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.defaultBackground === true,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, defaultBackground: e.target.checked })
                    },
                  }),
                  t('default_background')),
                h('label', { className: 'dar-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.useNativeJobs !== false,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, useNativeJobs: e.target.checked })
                    },
                  }),
                  t('native_jobs')),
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
                  t('peak_avoidance')),
                h('div', { className: 'dar-grid' },
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('cli_selection_label')),
                    h('select', {
                      className: 'dar-select',
                      value: draft.cliSelection || 'static',
                      onChange: (e) => {
                        setNotice(null)
                        setDraft({ ...draft, cliSelection: e.target.value })
                      },
                    }, [
                      h('option', { key: 'static', value: 'static' }, t('cli_selection_static')),
                      h('option', { key: 'adaptive', value: 'adaptive' }, t('cli_selection_adaptive')),
                    ]))),
                h('label', { className: 'dar-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.allowLocalModels === true,
                    onChange: (e) => {
                      setNotice(null)
                      setDraft({ ...draft, allowLocalModels: e.target.checked })
                    },
                  }),
                  t('local_models_enable')),
                draft.allowLocalModels === true
                  ? h('label', { className: 'dar-field' },
                      h('span', { className: 'dar-label' }, t('local_providers_label')),
                      h('input', {
                        className: 'dar-input',
                        placeholder: t('local_providers_placeholder'),
                        value: (draft.localProviders || []).join(', '),
                        onChange: (e) => {
                          setNotice(null)
                          setDraft({
                            ...draft,
                            localProviders: e.target.value.split(',').map((x) => x.trim()).filter(Boolean),
                          })
                        },
                      }),
                      detectedLocalProviders.length > 0
                        ? h('span', { className: 'dar-item-meta' },
                            t('local_models_detected', { providers: detectedLocalProviders.join(', ') }))
                        : null)
                  : null),

              // Presets & config portability
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-box-title' }, t('preset_label')),
                h('div', { className: 'dar-row' },
                  ...PRESET_NAMES.map((name) => h('button', {
                    key: name,
                    type: 'button',
                    className: 'dar-btn small',
                    disabled: saving,
                    onClick: () => void handleApplyPreset(name),
                  }, t('preset_' + name))),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn small',
                    disabled: saving,
                    onClick: () => void handleExportConfig(),
                  }, t('export_config')),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn small',
                    disabled: saving || !importText.trim(),
                    onClick: () => void handleImportConfig(),
                  }, t('import_config'))),
                h('textarea', {
                  className: 'dar-input',
                  style: { width: '100%', minHeight: '72px', padding: '6px 10px', boxSizing: 'border-box' },
                  placeholder: t('import_placeholder'),
                  value: importText,
                  onChange: (e) => setImportText(e.target.value),
                }),
                exportJson
                  ? h('pre', { className: 'dar-tv-pre' }, exportJson)
                  : null),

              mountWarning
                ? h('div', { className: 'dar-box' },
                    h('div', { className: 'dar-row' },
                      h('span', { className: 'dar-badge warn' }, t('mount_warn_title')),
                      h('span', { className: 'dar-sub' },
                        t(mountInfo.state === 'duplicate' ? 'mount_warn_duplicate' : 'mount_warn_manual'))),
                    h('div', { className: 'dar-row' },
                      h('span', { className: 'dar-label' }, t('mount_warn_profile')),
                      h('code', { className: 'dar-code' }, mountInfo.profileDir || mountInfo.files?.homePatch || '')),
                    h('span', { className: 'dar-sub' }, t('mount_warn_fix')),
                    h('code', { className: 'dar-code' }, t('mount_repair_command')))
                : null,

              // Tier layout presets, tabs & editor
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-box-title' }, t('tier_section_title')),
                h('div', { className: 'dar-row' },
                  h('span', { className: 'dar-label' }, t('tier_layout_label')),
                  ...['default', 'compact', 'fast'].map((key) => h('button', {
                    key,
                    type: 'button',
                    className: 'dar-btn small',
                    disabled: saving,
                    onClick: () => handleApplyTierLayout(key),
                  }, t('tier_layout_' + key)))),
                h('p', { className: 'dar-sub' }, t('tier_layout_hint')),
                h('div', { className: 'dar-tabs' },
                  tierEntries.map(([tierId, entry]) => h('button', {
                    key: tierId,
                    type: 'button',
                    className: 'dar-tab' + (activeTierId === tierId ? ' active' : ''),
                    onClick: () => {
                      setActiveTier(tierId)
                      resetDrag()
                    },
                  }, entry.name || tierDisplayName(draft?.tiers, tierId)))),

                h('div', { className: 'dar-grid' },
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('tier_name_label')),
                    h('input', {
                      className: 'dar-input',
                      maxLength: 40,
                      value: tierCfg.name || '',
                      onChange: (e) => updateTier(activeTierId, (cur) => ({ ...cur, name: e.target.value })),
                    })),
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('tier_desc_label')),
                    h('input', {
                      className: 'dar-input',
                      placeholder: t('tier_desc_placeholder'),
                      value: tierCfg.description || '',
                      onChange: (e) => updateTier(activeTierId, (cur) => ({ ...cur, description: e.target.value })),
                    }))),
                tierCfg.role === 'review'
                  ? h('span', { className: 'dar-badge warn' }, t('tier_review_badge'))
                  : null,

                h('div', { className: 'dar-grid' },
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('tier_prefer')),
                    h('select', {
                      className: 'dar-select',
                      value: tierCfg.preferBackend || 'auto',
                      onChange: (e) => updateTier(activeTierId, (cur) => ({ ...cur, preferBackend: e.target.value })),
                    }, PREFER_OPTIONS.map((opt) => h('option', { key: opt, value: opt }, preferLabel(opt, t))))),
                  h('label', { className: 'dar-field' },
                    h('span', { className: 'dar-label' }, t('tier_escalate')),
                    h('select', {
                      className: 'dar-select',
                      value: tierCfg.escalateTo || '',
                      onChange: (e) => updateTier(activeTierId, (cur) => ({ ...cur, escalateTo: e.target.value || null })),
                    }, [
                      h('option', { key: 'none', value: '' }, t('escalate_none')),
                      ...tierEntries
                        .filter(([tierId]) => tierId !== activeTierId)
                        .map(([tierId]) => h('option', { key: tierId, value: tierId }, tierDisplayName(draft?.tiers, tierId))),
                    ]))),

                h('details', { className: 'dar-box' },
                  h('summary', { className: 'dar-box-title' }, t('tier_advanced')),
                  h('div', { className: 'dar-grid' },
                    h('label', { className: 'dar-field' },
                      h('span', { className: 'dar-label' }, t('tier_range_min')),
                      h('input', {
                        className: 'dar-input',
                        type: 'number',
                        step: '0.1',
                        min: '0',
                        disabled: tierCfg.role === 'review',
                        value: Number.isFinite(tierCfg.minScore) ? tierCfg.minScore : '',
                        onChange: (e) => updateTier(activeTierId, (cur) => ({
                          ...cur,
                          minScore: e.target.value === '' ? 0 : Number(e.target.value),
                        })),
                      })),
                    h('label', { className: 'dar-field' },
                      h('span', { className: 'dar-label' }, t('tier_range_max')),
                      h('input', {
                        className: 'dar-input',
                        type: 'number',
                        step: '0.1',
                        min: '0',
                        disabled: tierCfg.role === 'review',
                        placeholder: t('tier_unbounded'),
                        value: tierCfg.maxScore === null || tierCfg.maxScore === undefined ? '' : tierCfg.maxScore,
                        onChange: (e) => updateTier(activeTierId, (cur) => ({
                          ...cur,
                          maxScore: e.target.value === '' ? null : Number(e.target.value),
                        })),
                      }))),
                  h('p', { className: 'dar-sub' }, t('tier_range_hint')),
                  h('label', { className: 'dar-check' },
                    h('input', {
                      type: 'checkbox',
                      checked: tierCfg.role === 'review',
                      onChange: (e) => handleToggleReview(e.target.checked),
                    }),
                    t('tier_role_review_label'))),
                h('div', { className: 'dar-row' },
                  h('button', {
                    type: 'button',
                    className: 'dar-btn small danger',
                    disabled: saving,
                    onClick: () => handleRemoveTier(activeTierId),
                  }, t('tier_remove_btn'))),

                // DSH routes list
                h('div', { className: 'dar-box-title' }, t('dsh_routes_title')),
                h('p', { className: 'dar-sub' }, t('dsh_routes_hint')),
                tierCfg.dsh.length === 0
                  ? h('p', { className: 'dar-sub' }, t('dsh_routes_empty'))
                  : h('div', { className: 'dar-list' },
                      tierCfg.dsh.map((item, idx) => {
                        const st = dshRouteStatus(item)
                        const itemKey = item.provider + '/' + item.model + (item.reasoningEffort ? ':' + item.reasoningEffort : '')
                        return h('div', {
                          key: itemKey,
                          className: 'dar-item'
                            + (dragState?.list === 'dsh' && dragState.from === idx ? ' dragging' : '')
                            + (dragState?.list === 'dsh' && dragState.over === idx && dragState.from !== idx ? ' drag-over' : ''),
                          onDragOver: (event) => handleDragOver('dsh', event, idx),
                          onDrop: (event) => handleDrop('dsh', event, idx),
                          onDragEnd: resetDrag,
                        },
                          h('span', {
                            className: 'dar-drag-handle',
                            draggable: true,
                            title: t('drag_handle'),
                            'aria-label': t('drag_handle'),
                            onDragStart: (event) => handleDragStart('dsh', event, idx),
                            onDragEnd: resetDrag,
                          }, '⋮⋮'),
                          h('div', { className: 'dar-item-main' },
                            h('div', { className: 'dar-row' },
                              h('span', { className: 'dar-item-name' }, (idx + 1) + '. ' + item.provider + '/' + item.model + (item.reasoningEffort ? ' · ' + item.reasoningEffort : '')),
                              h('span', { className: 'dar-badge ' + st.kind }, st.text)),
                            item.note ? h('span', { className: 'dar-item-meta' }, item.note) : null),
                          h('div', { className: 'dar-row' },
                            h('button', {
                              type: 'button',
                              className: 'dar-btn small',
                              disabled: idx === 0,
                              onClick: () => updateTier(activeTierId, (cur) => ({ ...cur, dsh: moveListItem(cur.dsh, idx, idx - 1) })),
                            }, t('move_up')),
                            h('button', {
                              type: 'button',
                              className: 'dar-btn small',
                              disabled: idx === tierCfg.dsh.length - 1,
                              onClick: () => updateTier(activeTierId, (cur) => ({ ...cur, dsh: moveListItem(cur.dsh, idx, idx + 1) })),
                            }, t('move_down')),
                            h('button', {
                              type: 'button',
                              className: 'dar-btn small danger',
                              onClick: () => updateTier(activeTierId, (cur) => ({ ...cur, dsh: cur.dsh.filter((_, i) => i !== idx) })),
                            }, t('remove'))))
                      })),

                // Add DSH model form
                h('div', { className: 'dar-label' }, t('add_dsh_title')),
                catalogOptions.length > 0
                  ? h('select', {
                      className: 'dar-select',
                      value: selectedCatalogModel ? selectedCatalogModel.key : '',
                      onChange: (e) => {
                        const hit = catalogOptions.find((x) => x.key === e.target.value)
                        if (hit) {
                          setNewDsh({
                            ...EMPTY_DSH_ROUTE_INPUT,
                            provider: hit.provider,
                            model: hit.model,
                          })
                        }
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
                    disabled: !normalizeDshRouteInput(newDsh),
                    onClick: handleAddDshRoute,
                  }, t('add_btn'))),

                // CLI routes list
                h('div', { className: 'dar-box-title', style: { marginTop: '6px' } }, t('cli_routes_title')),
                h('p', { className: 'dar-sub' }, t('cli_routes_hint')),
                tierCfg.cli.length === 0
                  ? h('p', { className: 'dar-sub' }, t('cli_routes_empty'))
                  : h('div', { className: 'dar-list' },
                      tierCfg.cli.map((item, idx) => {
                        const installed = Boolean(clis[item.backend]?.installed)
                        const itemKey = item.backend + ':' + (item.model || '') + ':' + (item.effort || '')
                        return h('div', {
                          key: itemKey,
                          className: 'dar-item'
                            + (dragState?.list === 'cli' && dragState.from === idx ? ' dragging' : '')
                            + (dragState?.list === 'cli' && dragState.over === idx && dragState.from !== idx ? ' drag-over' : ''),
                          onDragOver: (event) => handleDragOver('cli', event, idx),
                          onDrop: (event) => handleDrop('cli', event, idx),
                          onDragEnd: resetDrag,
                        },
                          h('span', {
                            className: 'dar-drag-handle',
                            draggable: true,
                            title: t('drag_handle'),
                            'aria-label': t('drag_handle'),
                            onDragStart: (event) => handleDragStart('cli', event, idx),
                            onDragEnd: resetDrag,
                          }, '⋮⋮'),
                          h('div', { className: 'dar-item-main' },
                            h('div', { className: 'dar-row' },
                              h('span', { className: 'dar-item-name' },
                                (idx + 1) + '. ' + item.backend + (item.model ? ' / ' + item.model : '') + (item.effort ? ' · ' + item.effort : '')),
                              h('span', { className: 'dar-badge ' + (installed ? 'ok' : 'off') },
                                installed ? t('cli_installed') : t('route_cli_missing'))),
                            !item.model && cliModels[item.backend]?.defaultModel
                              ? h('span', { className: 'dar-item-meta' }, t('cli_inherits_default', { model: cliModels[item.backend].defaultModel }))
                              : null,
                            item.note ? h('span', { className: 'dar-item-meta' }, item.note) : null),
                          h('div', { className: 'dar-row' },
                            h('button', {
                              type: 'button',
                              className: 'dar-btn small',
                              disabled: idx === 0,
                              onClick: () => updateTier(activeTierId, (cur) => ({ ...cur, cli: moveListItem(cur.cli, idx, idx - 1) })),
                            }, t('move_up')),
                            h('button', {
                              type: 'button',
                              className: 'dar-btn small',
                              disabled: idx === tierCfg.cli.length - 1,
                              onClick: () => updateTier(activeTierId, (cur) => ({ ...cur, cli: moveListItem(cur.cli, idx, idx + 1) })),
                            }, t('move_down')),
                            h('button', {
                              type: 'button',
                              className: 'dar-btn small danger',
                              onClick: () => updateTier(activeTierId, (cur) => ({ ...cur, cli: cur.cli.filter((_, i) => i !== idx) })),
                            }, t('remove'))))
                      })),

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
                      const mod = newCli.model.trim()
                      const eff = newCli.effort.trim()
                      if (tierCfg.cli.some((x) => x.backend === newCli.backend && (x.model || '') === mod && (x.effort || '') === eff)) {
                        setError(t('route_duplicate'))
                        return
                      }
                      setError(null)
                      const entry = {
                        backend: newCli.backend,
                        ...(mod ? { model: mod } : {}),
                        ...(eff ? { effort: eff } : {}),
                        ...(newCli.note.trim() ? { note: newCli.note.trim() } : {}),
                      }
                      updateTier(activeTierId, (cur) => ({ ...cur, cli: [...cur.cli, entry] }))
                      setNewCli({ backend: newCli.backend, model: '', effort: '', note: '' })
                    },
                  }, t('add_btn')))),

              // Add tier (draft-only, saved together with the rest)
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-box-title' }, t('tier_add_title')),
                h('div', { className: 'dar-add-row' },
                  h('input', {
                    className: 'dar-input',
                    maxLength: 40,
                    placeholder: t('tier_add_name_placeholder'),
                    value: newTier.name,
                    onChange: (e) => setNewTier({ ...newTier, name: e.target.value }),
                  }),
                  h('select', {
                    className: 'dar-select',
                    value: newTier.template,
                    onChange: (e) => setNewTier({ ...newTier, template: e.target.value }),
                  }, ['blank', 'light', 'standard', 'heavy', 'review'].map((key) => (
                    h('option', { key, value: key }, t('tier_template_' + key))
                  ))),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn',
                    disabled: saving || !newTier.name.trim(),
                    onClick: handleAddTier,
                  }, t('tier_add_btn')))),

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
                error ? h('span', { className: 'dar-msg-err' }, error) : null),

              // Dry-run classifier & route preview
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-box-title' }, t('test_title')),
                h('div', { className: 'dar-row' },
                  h('input', {
                    className: 'dar-input',
                    style: { flex: '1 1 260px' },
                    placeholder: t('test_placeholder'),
                    value: testTask,
                    onChange: (e) => setTestTask(e.target.value),
                    onKeyDown: (e) => { if (e.key === 'Enter') void handleTestPlan() },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn',
                    disabled: testing || !testTask.trim(),
                    onClick: () => void handleTestPlan(),
                  }, testing ? t('testing') : t('test_btn'))),
                testResult
                  ? h('div', { className: 'dar-list' },
                      h('div', { className: 'dar-sub' },
                        testResult.classification?.tier + ' (' + (testResult.classification?.tierName || testResult.policyLabel || '') + ') · '
                          + (testResult.classification?.domain || '') + ' · score=' + (testResult.classification?.score ?? '?')
                          + ' · confidence=' + (testResult.classification?.confidence || '?')
                          + ' — ' + (testResult.classification?.reasons || []).join('; ')),
                      h('div', { className: 'dar-badges' },
                        (testResult.candidates || []).map((c, idx) => h('span', { key: idx + ':' + c.key, className: 'dar-badge ' + (idx === 0 ? 'ok' : 'off') },
                          (idx + 1) + '. ' + c.key))))
                  : null),

              // Environment diagnostics (read-only)
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-row' },
                  h('span', { className: 'dar-box-title' }, t('doctor_title')),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn small',
                    disabled: doctorLoading,
                    onClick: () => void handleDiagnose(),
                  }, doctorLoading ? t('doctor_running') : t('doctor_run'))),
                doctor
                  ? h('div', null,
                      h('div', { className: 'dar-badges' },
                        h('span', { className: 'dar-badge ' + (doctor.status === 'ok' ? 'ok' : 'warn') },
                          t('doctor_summary', doctor.summary || { ok: 0, warn: 0, fail: 0 }))),
                      h('div', { className: 'dar-list' },
                        (doctor.checks || []).map((check) => h('div', { key: check.id, className: 'dar-item' },
                          h('div', { className: 'dar-item-main' },
                            h('div', { className: 'dar-row' },
                              h('span', { className: 'dar-item-name' }, t('doctor_check_' + String(check.id).replace(/-/g, '_'))),
                              h('span', { className: 'dar-badge ' + (check.status === 'ok' ? 'ok' : check.status === 'info' ? 'off' : 'warn') }, check.status)),
                            h('span', { className: 'dar-item-meta' }, check.message),
                            check.hint
                              ? h('span', { className: 'dar-item-meta' }, t('doctor_hint_label') + ': ' + check.hint)
                              : null)))))
                  : null),

              // Version & update status (read-only, network failures are contained)
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-head' },
                  h('div', null,
                    h('div', { className: 'dar-box-title' }, t('update_title')),
                    h('p', { className: 'dar-sub' }, t('update_subtitle'))),
                  h('button', {
                    type: 'button',
                    className: 'dar-btn small',
                    disabled: updateLoading,
                    onClick: () => void handleCheckUpdate(true),
                  }, updateLoading ? t('update_checking') : t('update_check'))),
                updateInfo
                  ? h('div', { className: 'dar-list' },
                      h('div', { className: 'dar-row' },
                        h('span', {
                          className: 'dar-badge ' + (updateInfo.ok ? (updateInfo.hasUpdate ? 'warn' : 'ok') : 'off'),
                        }, updateInfo.ok
                          ? (updateInfo.hasUpdate
                              ? t('update_available', { version: updateInfo.latestVersion, current: updateInfo.currentVersion })
                              : t('update_latest', { version: updateInfo.currentVersion }))
                          : t('update_failed', { error: updateInfo.error || 'unknown' })),
                        updateInfo.currentVersion
                          ? h('span', { className: 'dar-sub' }, t('update_current', { version: updateInfo.currentVersion }))
                          : null),
                      updateInfo.ok && updateInfo.ahead
                        ? h('span', { className: 'dar-sub' }, t('update_ahead'))
                        : null,
                      updateInfo.ok && updateInfo.hasUpdate
                        ? h('div', null,
                            h('span', { className: 'dar-sub' }, t('update_command_hint')),
                            h('code', { className: 'dar-code' }, updateInfo.updateCommand),
                            h('div', { className: 'dar-row' },
                              h('button', {
                                type: 'button',
                                className: 'dar-btn small',
                                onClick: () => void handleCopyUpdateCommand(),
                              }, t('update_copy')),
                              updateInfo.releasesUrl
                                ? h('a', {
                                    className: 'dar-btn small',
                                    href: updateInfo.releasesUrl,
                                    target: '_blank',
                                    rel: 'noreferrer',
                                    style: { display: 'inline-flex', alignItems: 'center', textDecoration: 'none' },
                                  }, t('update_open'))
                                : null),
                            h('span', { className: 'dar-sub' }, t('update_npm_hint', { command: updateInfo.npmCommand || 'pnpm add dsh-agent-router@latest' })))
                        : null,
                      !updateInfo.ok
                        ? h('span', { className: 'dar-sub' }, t('update_offline_hint'))
                        : null,
                      updateInfo.checkedAt
                        ? h('span', { className: 'dar-sub' }, t('update_checked_at', { at: new Date(updateInfo.checkedAt).toLocaleTimeString() }))
                        : null)
                  : h('p', { className: 'dar-sub' }, t('update_idle'))),

              // Active background CLI jobs
              activeJobs.length > 0
                ? h('div', { className: 'dar-box' },
                    h('div', { className: 'dar-box-title' }, t('active_jobs_title', { count: activeJobs.length })),
                    h('div', { className: 'dar-list' },
                      activeJobs.map((job) => h('div', { key: job.runId, className: 'dar-item' },
                        h('div', { className: 'dar-item-main' },
                          h('div', { className: 'dar-row' },
                            h('span', { className: 'dar-item-name' }, job.runId + ' · ' + job.tier + ' · ' + job.backend),
                            h('span', { className: 'dar-badge warn' }, job.status + ' · ' + Math.round((job.elapsedMs || 0) / 1000) + 's')),
                          job.progress ? h('span', { className: 'dar-item-meta' }, job.progress) : null),
                        h('button', {
                          type: 'button',
                          className: 'dar-btn small danger',
                          onClick: () => void handleCancelRun(job.runId),
                        }, t('cancel_job'))))))
                : null,

              // Recent routed runs
              h('div', { className: 'dar-box' },
                h('div', { className: 'dar-head' },
                  h('div', { className: 'dar-box-title' }, t('recent_title', { count: recentRuns.length })),
                  recentRuns.length > 0
                    ? h('button', {
                        type: 'button',
                        className: 'dar-btn small',
                        onClick: () => setShowRuns(!showRuns),
                      }, showRuns ? t('recent_toggle_hide') : t('recent_toggle_show'))
                    : null),
                recentRuns.length === 0
                  ? h('p', { className: 'dar-sub' }, t('recent_empty'))
                  : (showRuns
                      ? h('div', { className: 'dar-list' },
                          recentRuns.map((r) => h('div', { key: r.runId, className: 'dar-item' },
                            h('div', { className: 'dar-item-main' },
                              h('div', { className: 'dar-row' },
                                h('span', { className: 'dar-item-name' }, r.runId + ' · ' + (r.tier || '?') + ' · ' + (r.route || r.backend || '?') + (r.model ? ' (' + r.model + ')' : '')),
                                h('span', { className: 'dar-badge ' + (r.status === 'completed' ? 'ok' : (r.status === 'failed' || r.status === 'cancelled' ? 'warn' : 'off')) }, r.status || 'unknown'),
                                r.worktree?.branch && !r.worktreeCleaned
                                  ? h('span', { className: 'dar-badge off' }, t('worktree_badge', { branch: r.worktree.branch }))
                                  : null,
                                r.mergeCommit ? h('span', { className: 'dar-badge ok' }, t('merged_badge') + ' ' + r.mergeCommit) : null),
                              r.description ? h('span', { className: 'dar-item-meta' }, r.description + (r.durationMs ? ' · ' + r.durationMs + 'ms' : '') + (typeof r.costUsd === 'number' ? ' · $' + r.costUsd.toFixed(4) : '')) : null,
                              r.error ? h('span', { className: 'dar-msg-err' }, r.error) : null))))
                      : null))))
        }
