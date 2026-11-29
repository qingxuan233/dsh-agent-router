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
    const PRESET_NAMES = ['safe', 'cost', 'quality']
    const CLI_BACKENDS = ['claude', 'codex', 'gemini', 'opencode', 'antigravity']
    const PREFER_OPTIONS = ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode', 'antigravity']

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
      section_subtitle: 'Configure difficulty tiers, their model routing chains, failure escalation, and local CLI priorities. Saves take effect immediately.',
      refresh: 'Refresh',
      loading: 'Loading router configuration…',
      load_error: 'Failed to load router state: {error}',
      remote_unavailable: 'Remote RPC service is unavailable in this deployment.',
      endpoint_missing: 'Router RPC endpoint is not mounted yet. Restart DSH if you just installed this plugin.',
      contract_mismatch: 'The running Host uses an older RPC contract ({host}) than this UI ({ui}). Restart DSH to enable the full API; existing endpoints still work.',
      cli_status_title: 'Local Agent CLIs',
      cli_installed: 'Installed',
      cli_missing: 'Not found',
      stats_title: 'Routing Ledger',
      stats_line: 'Total: {total} · Succeeded: {succeeded} · Running: {running} · Failed: {failed} · Escalated: {escalated}',
      subagent_sel_warn: 'DSH subagent-model-selection is disabled: native subagents are locked to the active session model. Enable subagent-model-selection-settings in DSH to let tiers switch DSH models freely (external CLIs are unaffected).',
      mount_warn_title: 'Non-standard mount',
      mount_warn_manual: 'This plugin is manually mounted in the profile patch; DSH will refuse to uninstall it until that hand-written block is removed.',
      mount_warn_duplicate: 'This plugin is both bundle-installed and manually mounted; DSH treats it as still in use and blocks uninstall.',
      mount_warn_profile: 'Profile path',
      mount_warn_fix: 'Run this in the profile directory, then fully restart DSH:',
      mount_repair_command: 'node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs repair',
      auto_fill_btn: 'Auto-Match Live Models',
      auto_fill_ok: 'Matched live DSH & CLI models into draft — review and click Save Configuration.',
      route_ok: 'Ready',
      route_missing_llm: 'Not in ctx.llm',
      route_blocked_allowlist: 'Not in allowlist',
      route_cli_missing: 'CLI not found',
      route_duplicate: 'This route already exists in the current tier.',
      test_title: 'Dry-Run Route Preview',
      test_placeholder: 'Enter a sample task (e.g. "Review auth diff for security issues")…',
      test_btn: 'Test Route',
      testing: 'Testing…',
      doctor_title: 'Environment Diagnostics',
      doctor_run: 'Run diagnostics',
      doctor_running: 'Diagnosing…',
      doctor_summary: '{ok} ok · {warn} warning(s) · {fail} error(s)',
      doctor_host_outdated: 'The running Host has not loaded the diagnose endpoint yet. Showing limited diagnostics — fully quit and relaunch DSH for the full report.',
      doctor_hint_label: 'Fix',
      doctor_check_host_rpc: 'Host RPC contract',
      doctor_check_dsh_catalog: 'DSH LLM catalog',
      doctor_check_subagent_model_selection: 'Subagent model selection',
      doctor_check_local_clis: 'Local agent CLIs',
      doctor_check_cli_selection: 'CLI selection mode',
      doctor_check_local_models: 'Local models',
      doctor_check_native_jobs: 'Native jobs',
      doctor_check_cost_meter: 'dsh-cost-meter',
      doctor_check_ledger: 'Routing ledger',
      doctor_check_mount: 'Install mount mode',
      doctor_check_background_queue: 'Background queue',
      recent_title: 'Recent Routed Runs ({count})',
      recent_empty: 'No routed tasks recorded yet.',
      recent_toggle_show: 'Show',
      recent_toggle_hide: 'Hide',
      summary_line: 'Tier routing · {prefer} · {clis}/{totalClis} CLIs ready · {total} runs',
      cooldowns_title: 'Circuit-Breaker Cooldowns',
      cooldowns_none: 'All routes healthy (no active cooldowns)',
      clear_cooldowns: 'Clear cooldowns',
      cooldown_item: '{key} ({sec}s left): {reason}',
      global_title: 'Global Policy',
      prefer_backend: 'Default backend preference',
      auto_escalate: 'Auto-escalate to the configured next tier on failure',
      budget_guard: 'Budget guard via dsh-cost-meter (prefer low-cost/CLI near limit)',
      peak_avoidance: 'Avoid DeepSeek-family routes during 2x peak pricing hours',
      adaptive_ranking: 'Adaptive routing via historical EWMA latency & success rates',
      default_background: 'Run external CLI dispatches asynchronously in background queue by default',
      native_jobs: 'Use the DSH native job registry (ctx.jobs) for background CLI runs when available',
      cli_selection_label: 'CLI candidate selection',
      cli_selection_static: 'static (configured chain only)',
      cli_selection_adaptive: 'adaptive (auto-add installed CLIs + EWMA)',
      local_models_enable: 'Allow local/self-hosted DSH models (Ollama, LM Studio, vLLM…)',
      local_providers_label: 'Local provider ids (comma-separated, empty = auto-detect)',
      local_providers_placeholder: 'e.g. ollama, lmstudio',
      local_models_detected: 'Detected local providers: {providers}',
      max_concurrent_cli: 'Max concurrent async CLI jobs',
      config_src_profile: 'Saved in Profile (cordis.patch.yml)',
      config_src_legacy: 'Legacy override (state.json)',
      config_src_default: 'Using built-in defaults',
      import_legacy_btn: 'Migrate Legacy Config to Profile',
      config_version_badge: 'schema v{version}',
      preset_label: 'Presets',
      preset_safe: 'Safe',
      preset_cost: 'Cost-saving',
      preset_quality: 'Quality-first',
      preset_applied: 'Applied {name} preset; tier routes were left unchanged.',
      export_config: 'Export Config',
      import_config: 'Import Config',
      import_placeholder: 'Paste an exported config JSON here…',
      export_ready: 'Config JSON is shown below; copy it to share.',
      import_empty: 'Paste a config JSON first.',
      import_applied: 'Config imported and applied immediately.',
      auto_fixed: 'auto-fixed {count} item(s): {detail}',
      import_legacy_ok: 'Migrated legacy state.json config into Profile cordis.patch.yml.',
      active_jobs_title: 'Active Background CLI Jobs ({count})',
      cancel_job: 'Cancel',
      job_cancelled: 'Cancelled job {runId}',
      worktree_badge: 'branch: {branch}',
      merged_badge: 'merged',
      cost_meter_title: 'dsh-cost-meter Link',
      cost_today: 'Today: {sym}{today}',
      cost_budget: 'Budget: {sym}{used} / {sym}{amount} ({pct}%)',
      cost_peak_on: 'Peak 2x active',
      cost_peak_off: 'Off-peak',
      cooldown_sec: 'Cooldown duration (sec)',
      timeout_sec: 'CLI timeout (sec)',
      tier_section_title: 'Difficulty Tier Routing Matrix',
      tier_T1_name: 'T1 · Light / Search',
      tier_T2_name: 'T2 · Standard / Code',
      tier_T3_name: 'T3 · Hard / Architecture',
      tier_T4_name: 'T4 · Review / Audit',
      tier_prefer: 'Tier backend preference',
      tier_escalate: 'Escalate on failure to',
      escalate_none: 'None (top tier)',
      tier_layout_label: 'Tier layout',
      tier_layout_default: '4 tiers',
      tier_layout_compact: '3 tiers',
      tier_layout_fast: '2 tiers',
      tier_layout_confirm: 'Switch to the "{name}" layout? Tiers with the same id keep their model chains.',
      tier_layout_applied: 'Applied the "{name}" layout — review and click Save Configuration.',
      tier_layout_hint: 'Presets only change tier names and score ranges; model chains are kept when the tier id matches.',
      tier_name_label: 'Tier name',
      tier_desc_label: 'What this tier handles',
      tier_desc_placeholder: 'e.g. search, summaries, small edits',
      tier_review_badge: 'Review tier',
      tier_advanced: 'Advanced: score range',
      tier_range_min: 'Minimum score',
      tier_range_max: 'Maximum score',
      tier_unbounded: 'No upper limit',
      tier_range_hint: 'Scores are internal difficulty numbers; most users never need to change them.',
      tier_role_review_label: 'Use this tier for review/audit tasks',
      tier_add_title: 'Add tier',
      tier_add_name_placeholder: 'New tier name (e.g. Quick fixes)',
      tier_template_blank: 'Blank normal tier',
      tier_template_light: 'Light tasks',
      tier_template_standard: 'Standard tasks',
      tier_template_heavy: 'Hard tasks',
      tier_template_review: 'Review tier',
      tier_add_btn: 'Add tier',
      tier_remove_btn: 'Delete tier',
      tier_remove_confirm: 'Delete tier "{name}"? Its routes will be removed from the draft.',
      tier_remove_last_error: 'Keep at least one normal (non-review) tier.',
      tier_validation_failed: 'Please fix the tier settings first.',
      dsh_routes_title: 'DSH Native Model Chain (ordered by priority)',
      dsh_routes_hint: 'Tried top to bottom within this tier; drag the handle to reorder. If a route fails, the next healthy candidate is attempted.',
      dsh_routes_empty: 'No DSH models configured for this tier.',
      drag_handle: 'Drag to reorder',
      cli_routes_title: 'Local CLI Chain (ordered by priority)',
      cli_routes_hint: 'Tried top to bottom within this tier; drag the handle to reorder. Missing or cooling-down CLIs are skipped automatically.',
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
      update_title: 'Version & Updates',
      update_subtitle: 'Checks the GitHub branch for a newer package version. Network failures never affect routing.',
      update_check: 'Check for Updates',
      update_checking: 'Checking…',
      update_current: 'Current version {version}',
      update_badge: 'Update {version} available',
      update_available: 'New version {version} available (current {current})',
      update_latest: 'Up to date ({version})',
      update_ahead: 'This build is newer than the GitHub branch.',
      update_failed: 'Unable to check for updates: {error}',
      update_offline_hint: 'Offline or GitHub unreachable. Routing, settings, and diagnostics keep working.',
      update_command_hint: 'Run in the DSH profile directory, then restart DSH:',
      update_copy: 'Copy command',
      update_copied: 'Update command copied to the clipboard.',
      update_open: 'Open on GitHub',
      update_npm_hint: 'Installed from npm instead? Run: {command}',
      update_checked_at: 'Checked {at}',
      update_idle: 'Update status has not been checked yet.',
    }

    const DICT_ZH = {
      section_title: '难度分级与多智能体路由配置',
      section_subtitle: '按任务难度维护档位、DSH 模型链、本地 CLI 优先级、熔断冷却与失败升阶，保存后立即生效。',
      refresh: '刷新状态',
      loading: '正在加载路由器配置…',
      load_error: '加载路由状态失败：{error}',
      remote_unavailable: '当前环境未挂载 Remote RPC 服务。',
      endpoint_missing: '路由器 RPC 接口尚未挂载（若刚安装本插件，请重启 DSH 生效）。',
      contract_mismatch: '运行中的 Host 使用的 RPC 契约（{host}）与当前面板（{ui}）不一致。请重启 DSH 以启用完整接口；现有端点仍可正常保存。',
      cli_status_title: '本机 Agent CLI 探测',
      cli_installed: '已安装',
      cli_missing: '未检测到',
      stats_title: '调度账本统计',
      stats_line: '总计: {total} · 成功: {succeeded} · 运行中: {running} · 失败: {failed} · 自动升阶: {escalated}',
      subagent_sel_warn: 'DSH 当前未开启 subagent-model-selection：原生子智能体仅能沿用主会话当前模型。如需让各档位自由切换不同 DSH 模型，请在 DSH 配置中开启 subagent-model-selection-settings（外部 CLI 不受此限制）。',
      mount_warn_title: '非标准挂载',
      mount_warn_manual: '检测到本插件被手工挂载到 profile 配置中；在删除这段手写内容前，DSH 会拒绝卸载。',
      mount_warn_duplicate: '本插件同时通过 bundle 注册和手工挂载安装，DSH 会认为组件仍在使用并阻止卸载。',
      mount_warn_profile: 'Profile 路径',
      mount_warn_fix: '请在 profile 目录执行以下命令，然后完整重启 DSH：',
      mount_repair_command: 'node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs repair',
      auto_fill_btn: '从本机已注册模型智能匹配',
      auto_fill_ok: '已按本机可用模型与 CLI 自动生成草稿，请检查后点击「保存配置」。',
      route_ok: '可用',
      route_missing_llm: '未在 ctx.llm 注册',
      route_blocked_allowlist: '不在子智能体白名单',
      route_cli_missing: 'CLI 未安装',
      route_duplicate: '当前档位已存在相同路由。',
      test_title: '路由定级实时试算',
      test_placeholder: '输入示例任务（如："审查 auth 模块是否存在并发安全漏洞"）…',
      test_btn: '测试路由',
      testing: '计算中…',
      doctor_title: '环境诊断',
      doctor_run: '运行诊断',
      doctor_running: '诊断中…',
      doctor_summary: '{ok} 项正常 · {warn} 项提示 · {fail} 项错误',
      doctor_host_outdated: '运行中的 Host 尚未加载 diagnose 端点，当前展示降级诊断。请完整退出并重启 DSH 后再试。',
      doctor_hint_label: '建议',
      doctor_check_host_rpc: 'Host RPC 契约',
      doctor_check_dsh_catalog: 'DSH 模型目录',
      doctor_check_subagent_model_selection: '子智能体模型选择',
      doctor_check_local_clis: '本机 Agent CLI',
      doctor_check_cli_selection: 'CLI 选择模式',
      doctor_check_local_models: '本地模型',
      doctor_check_native_jobs: '原生后台任务',
      doctor_check_cost_meter: 'dsh-cost-meter',
      doctor_check_ledger: '调度账本',
      doctor_check_mount: '安装挂载方式',
      doctor_check_background_queue: '后台队列',
      recent_title: '最近调度记录（{count}）',
      recent_empty: '暂无调度记录。',
      recent_toggle_show: '展开',
      recent_toggle_hide: '收起',
      summary_line: '多档位路由 · {prefer} · {clis}/{totalClis} 个 CLI 就绪 · 累计 {total} 次调度',
      cooldowns_title: '熔断冷却状态',
      cooldowns_none: '全部路由健康（当前无冷却项）',
      clear_cooldowns: '清除全部冷却',
      cooldown_item: '{key}（剩余 {sec}s）：{reason}',
      global_title: '全局策略',
      prefer_backend: '默认执行端倾向',
      auto_escalate: '同档全部失败时自动升到配置的下一档重试',
      budget_guard: '联动 dsh-cost-meter 预算告警：接近或超预算时优先低价/本地 CLI 路由',
      peak_avoidance: '联动峰谷计价：DeepSeek 2× 高峰时段优先非 DeepSeek / 本地 CLI',
      adaptive_ranking: '自适应排序：依据历史 EWMA 延迟与成功率动态微调同档优先级',
      default_background: '外部 CLI 任务默认走后台异步队列（不阻塞当前对话）',
      native_jobs: '后台 CLI 任务优先使用 DSH 原生 Job 运行时（ctx.jobs）',
      cli_selection_label: 'CLI 候选选择模式',
      cli_selection_static: 'static（严格按本档配置链）',
      cli_selection_adaptive: 'adaptive（自动补充已安装 CLI + EWMA 排序）',
      local_models_enable: '允许本地/自托管 DSH 模型（Ollama、LM Studio、vLLM 等）',
      local_providers_label: '本地 Provider ID（逗号分隔，留空自动识别）',
      local_providers_placeholder: '例如 ollama, lmstudio',
      local_models_detected: '已识别本地 Provider：{providers}',
      max_concurrent_cli: '后台 CLI 最大并发数',
      config_src_profile: '配置已托管至 Profile（cordis.patch.yml）',
      config_src_legacy: '旧版 state.json 覆盖生效中',
      config_src_default: '使用默认配置',
      import_legacy_btn: '迁移旧配置到 Profile',
      config_version_badge: '配置版本 v{version}',
      preset_label: '预设',
      preset_safe: '稳妥优先',
      preset_cost: '成本优先',
      preset_quality: '质量优先',
      preset_applied: '已应用「{name}」预设；各档位路由保持不变。',
      export_config: '导出配置',
      import_config: '导入配置',
      import_placeholder: '在此粘贴导出的配置 JSON…',
      export_ready: '配置 JSON 已生成，可复制分享。',
      import_empty: '请先粘贴配置 JSON。',
      import_applied: '配置已导入并立即生效。',
      auto_fixed: '已自动修复 {count} 项：{detail}',
      import_legacy_ok: '已将旧版 state.json 配置迁移写入 Profile cordis.patch.yml。',
      active_jobs_title: '运行中后台 CLI 队列（{count}）',
      cancel_job: '取消任务',
      job_cancelled: '已取消后台任务 {runId}',
      worktree_badge: '分支: {branch}',
      merged_badge: '已合入',
      cost_meter_title: 'dsh-cost-meter 联动状态',
      cost_today: '今日费用：{sym}{today}',
      cost_budget: '预算进度：{sym}{used} / {sym}{amount}（{pct}%）',
      cost_peak_on: '当前高峰 2× 计费',
      cost_peak_off: '当前非高峰',
      cooldown_sec: '失败冷却时长（秒）',
      timeout_sec: '外部 CLI 超时（秒）',
      tier_section_title: '难度档位路由表',
      tier_T1_name: 'T1 · 轻量检索/摘要',
      tier_T2_name: 'T2 · 标准编码/单测',
      tier_T3_name: 'T3 · 困难架构/排错',
      tier_T4_name: 'T4 · 异构审查/验收',
      tier_prefer: '本档执行端倾向',
      tier_escalate: '失败后升阶目标',
      escalate_none: '无（最高档）',
      tier_layout_label: '档位方案',
      tier_layout_default: '默认四档',
      tier_layout_compact: '精简三档',
      tier_layout_fast: '极速两档',
      tier_layout_confirm: '切换到「{name}」？同 id 的档位会保留原有模型链。',
      tier_layout_applied: '已切换到「{name}」方案，请检查后点击「保存配置」。',
      tier_layout_hint: '方案只调整档位名称与分数区间；同 id 档位的模型链保持不变。',
      tier_name_label: '档位名称',
      tier_desc_label: '这档负责什么',
      tier_desc_placeholder: '例如：搜索、摘要、小改动',
      tier_review_badge: '审查类档位',
      tier_advanced: '进阶设置：分数区间',
      tier_range_min: '最低分',
      tier_range_max: '最高分',
      tier_unbounded: '无上限',
      tier_range_hint: '分数是内部难度值，普通用户通常不需要修改。',
      tier_role_review_label: '把这一档用于审查/验收任务',
      tier_add_title: '新增档位',
      tier_add_name_placeholder: '新档位名称（例如：快速修复）',
      tier_template_blank: '空白普通档',
      tier_template_light: '轻量任务',
      tier_template_standard: '标准任务',
      tier_template_heavy: '困难任务',
      tier_template_review: '审查档',
      tier_add_btn: '新增档位',
      tier_remove_btn: '删除档位',
      tier_remove_confirm: '删除档位「{name}」？该档的模型链会从草稿中移除。',
      tier_remove_last_error: '至少需要保留一个普通（非审查）档位。',
      tier_validation_failed: '请先修正档位配置。',
      dsh_routes_title: 'DSH 原生模型优先级列表（自上而下依次尝试）',
      dsh_routes_hint: '同档内自上而下依次尝试；拖拽左侧手柄可调整顺序，失败时自动顺延下一个健康候选。',
      dsh_routes_empty: '本档尚未配置 DSH 原生模型。',
      drag_handle: '拖拽排序',
      cli_routes_title: '本机 CLI 优先级列表（自上而下依次尝试）',
      cli_routes_hint: '同档内自上而下依次尝试；拖拽左侧手柄可调整顺序。未安装或冷却中的 CLI 会自动跳过。',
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
      update_title: '版本与更新',
      update_subtitle: '检查 GitHub 分支上是否有更新版本；离线或网络失败不影响路由与配置。',
      update_check: '检测更新',
      update_checking: '正在检测…',
      update_current: '当前版本 {version}',
      update_badge: '可更新至 {version}',
      update_available: '发现新版本 {version}（当前 {current}）',
      update_latest: '已是最新版本（{version}）',
      update_ahead: '当前本地版本高于 GitHub 分支。',
      update_failed: '无法检测更新：{error}',
      update_offline_hint: '离线或 GitHub 不可达；路由、设置与诊断仍可正常使用。',
      update_command_hint: '在 DSH profile 目录执行以下命令，然后重启 DSH：',
      update_copy: '复制命令',
      update_copied: '更新命令已复制到剪贴板。',
      update_open: '在 GitHub 查看',
      update_npm_hint: '如果是从 npm 安装：{command}',
      update_checked_at: '检测时间 {at}',
      update_idle: '尚未检测更新状态。',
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
.dar-item.dragging{opacity:.55;}
.dar-item.drag-over{border-color:var(--dsw-alias-label-primary);box-shadow:inset 0 2px 0 var(--dsw-alias-label-primary);}
.dar-drag-handle{display:inline-flex;align-items:center;justify-content:center;width:16px;flex:0 0 16px;color:var(--dsw-alias-label-tertiary);cursor:grab;font-size:12px;line-height:1;letter-spacing:-2px;user-select:none;}
.dar-drag-handle:active{cursor:grabbing;}
.dar-item-main{flex:1 1 220px;min-width:0;display:flex;flex-direction:column;gap:2px;}
.dar-item-name{font-size:12px;font-weight:600;overflow-wrap:anywhere;}
.dar-item-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;}
.dar-add-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px;align-items:center;}
.dar-btn{appearance:none;height:30px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;}
.dar-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);}
.dar-btn:disabled{opacity:.45;cursor:default;}
.dar-code{display:block;margin:4px 0;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);border:.5px solid var(--dsw-alias-border-l2);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;user-select:all;}
.dar-btn.primary{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3);border-color:transparent;font-weight:500;}
.dar-btn.small{height:26px;padding:0 8px;font-size:11px;}
.dar-btn.danger{color:var(--dsw-alias-state-error-primary);}
.dar-msg-ok{font-size:12px;color:var(--dsw-alias-state-success-primary);}
.dar-msg-err{font-size:12px;color:var(--dsw-alias-state-error-primary);}
.dar-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;}
.dar-tv{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));font-size:12px;}
.dar-tv-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;cursor:pointer;}
.dar-tv-pre{margin:0;padding:8px;border-radius:6px;background:var(--dsw-alias-bg-base,#111);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;}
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

    /**
     * Single source of truth for the Typert RPC endpoint surface.
     *
     * Consumed by the Host descriptor (`lib/typert.host.js`), the RPC mount
     * (`lib/router/rpc.js`), and the browser client (inlined by
     * `scripts/build-client.mjs`). Add a method to all three by editing this list.
     *
     * @module dsh-agent-router/lib/rpc-contract
     */

    const RPC_ENDPOINTS = Object.freeze([
      'getState',
      'saveConfig',
      'resetConfig',
      'clearCooldowns',
      'testPlan',
      'diagnose',
      'getRunStatus',
      'cancelRun',
      'importLegacyConfig',
      'applyPreset',
      'exportConfig',
      'importConfig',
      'exportMetrics',
      'checkUpdate',
    ])

    /**
     * Stable short hash of the endpoint surface.
     *
     * Both the Host and the browser bundle compute this from the same list, so a
     * running Host that predates a newly added endpoint is detectable at runtime
     * instead of failing with a bare HTTP 404.
     *
     * @param {readonly string[]} [endpoints]
     * @returns {string}
     */
    function contractVersion(endpoints = RPC_ENDPOINTS) {
      const text = [...endpoints].sort().join('|')
      let hash = 0x811c9dc5
      for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return `rpc-${hash.toString(16).padStart(8, '0')}`
    }

    /**
     * Model suitability scoring shared by the Host router and the Browser auto-match UI.
     * Pure functions only, so the client build can inline this module verbatim.
     * @module dsh-agent-router/lib/model-score
     */

    /**
     * Classify a model ID into a coarse family for heterogeneity checks.
     * @param {string} modelId
     */
    function modelFamilyOf(modelId) {
      const m = String(modelId || '').toLowerCase()
      if (m.includes('deepseek')) return 'deepseek'
      if (m.includes('claude')) return 'claude'
      if (m.includes('gemini')) return 'gemini'
      if (m.includes('gpt') || m.includes('codex') || /^o[134]/.test(m)) return 'openai'
      if (m.includes('kimi') || m.includes('moonshot')) return 'moonshot'
      if (m.includes('glm')) return 'zhipu'
      if (m.includes('qwen')) return 'qwen'
      if (m.includes('mimo')) return 'mimo'
      return m.split(/[-_/]/)[0] || 'other'
    }

    /**
     * Score a live DSH model ID for suitability in a tier.
     * Accepts either a canonical T1-T4 key or a capability band
     * (`light`/`standard`/`heavy`/`review`), so custom tier ids work unchanged.
     * Enables zero-config out-of-the-box routing on any user's `ctx.llm` catalog.
     * @param {string} modelId
     * @param {'T1'|'T2'|'T3'|'T4'|'light'|'standard'|'heavy'|'review'} tier
     * @param {string|null} [parentModel]
     */
    function scoreModelForTier(modelId, tier, parentModel = null) {
      const m = String(modelId || '').toLowerCase()
      if (/image|tts|whisper|embedding|moderation/.test(m)) return -100
      const isLight = /flash|eco|mini|lite|nano|haiku|fast|small|low\b/.test(m)
      const isCoding = /code|coder|codex|sonnet|chat|medium|dev/.test(m)
      const isHeavy = /pro\b|opus|reasoner|thinking|xhigh|high\b|max\b|r1\b|o3\b|orchestrator|hydrogen/.test(m)
      const band = tier === 'T1' || tier === 'light'
        ? 'light'
        : (tier === 'T3' || tier === 'heavy'
          ? 'heavy'
          : (tier === 'T4' || tier === 'review' ? 'review' : 'standard'))
      let score = 0
      if (band === 'light') {
        if (isLight) score += 30
        if (/eco|lite|mini|haiku|low\b/.test(m)) score += 10
        if (m === 'deepseek-chat') score += 20
        if (isHeavy) score -= 25
      } else if (band === 'standard') {
        if (isCoding) score += 25
        if (isLight && !/lite|nano|low\b/.test(m)) score += 10
        if (m === 'deepseek-chat') score += 20
        if (/xhigh|opus/.test(m)) score -= 10
      } else if (band === 'heavy') {
        if (isHeavy) score += 30
        if (isLight && !/high/.test(m)) score -= 20
      } else if (band === 'review') {
        if (isHeavy) score += 25
        if (isCoding) score += 10
        if (parentModel && modelFamilyOf(modelId) !== modelFamilyOf(parentModel)) score += 20
        if (isLight && !/high/.test(m)) score -= 15
      }
      return score
    }

    /**
     * Configurable difficulty tier metadata, layout presets, normalization, and
     * helper lookups shared by the Host and the browser UI.
     *
     * Zero imports by design so `scripts/build-client.mjs` can inline this module
     * verbatim into the committed `client.js` artifact.
     *
     * @module dsh-agent-router/lib/tier-presets
     */

    const TIER_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
    const MAX_TIERS = 10
    const MAX_TIER_NAME = 40
    const DEFAULT_TIER_LAYOUT = 'default'
    const TIER_ROLES = Object.freeze(['normal', 'review'])
    const PREFER_BACKENDS = Object.freeze(['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode', 'antigravity'])
    const TIER_CLI_BACKENDS = Object.freeze(['claude', 'codex', 'gemini', 'opencode', 'antigravity'])

    const TOOL_POLICY_NAME = /^[A-Za-z0-9_.:-]{1,80}$/
    const MAX_POLICY_TOOLS = 32

    /**
     * Normalize a tier's declarative `toolPolicies` value while rejecting unsafe or
     * malformed tool names. Kept dependency-free because this module is inlined
     * into the browser bundle.
     * @param {unknown} value
     * @returns {{ allow?: string[], deny?: string[] } | undefined}
     */
    function normalizeToolPolicy(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
      const out = {}
      for (const key of ['allow', 'deny']) {
        if (!Object.hasOwn(value, key) || !Array.isArray(value[key])) continue
        const list = []
        for (const item of value[key]) {
          if (typeof item !== 'string') continue
          const name = item.trim()
          if (!TOOL_POLICY_NAME.test(name) || list.includes(name)) continue
          list.push(name)
          if (list.length >= MAX_POLICY_TOOLS) break
        }
        if (list.length > 0) out[key] = list
      }
      return Object.keys(out).length > 0 ? out : undefined
    }

    const BAND_SCORE_KEY = Object.freeze({ light: 'T1', standard: 'T2', heavy: 'T3', review: 'T4' })

    function round(value, digits = 2) {
      const factor = 10 ** digits
      return Math.round(value * factor) / factor
    }

    function clone(value) {
      if (Array.isArray(value)) return value.map(clone)
      if (value && typeof value === 'object') {
        const out = {}
        for (const [k, v] of Object.entries(value)) out[k] = clone(v)
        return out
      }
      return value
    }

    function cleanText(value, limit = Infinity) {
      if (typeof value !== 'string') return ''
      const text = value.trim()
      return text.length > limit ? text.slice(0, limit) : text
    }

    /** Default four-tier skeleton. Route chains are attached by `lib/defaults.js`. */
    const DEFAULT_TIER_SKELETON = Object.freeze([
      Object.freeze({
        id: 'T1',
        name: '轻量检索',
        description: '搜索、总结、格式转换等小任务',
        role: 'normal',
        minScore: 0,
        maxScore: 1.5,
      }),
      Object.freeze({
        id: 'T2',
        name: '标准开发',
        description: '常规编码、单元测试、普通修复',
        role: 'normal',
        minScore: 1.5,
        maxScore: 3,
      }),
      Object.freeze({
        id: 'T3',
        name: '复杂攻坚',
        description: '架构设计、跨模块重构、疑难排错',
        role: 'normal',
        minScore: 3,
        maxScore: null,
      }),
      Object.freeze({
        id: 'T4',
        name: '审查验收',
        description: '代码审查、安全审计、交叉验证',
        role: 'review',
        minScore: null,
        maxScore: null,
      }),
    ])

    /** Ready-made tier layouts offered to non-technical users. */
    const TIER_LAYOUT_PRESETS = Object.freeze({
      default: Object.freeze({
        label: '默认四档',
        description: '轻量 / 标准 / 复杂 / 审查',
        tiers: Object.freeze(DEFAULT_TIER_SKELETON.map(entry => ({ ...entry }))),
      }),
      compact: Object.freeze({
        label: '精简三档',
        description: '轻量 / 标准 / 审查',
        tiers: Object.freeze([
          { id: 'T1', name: '快速处理', description: '搜索、总结、格式转换等小任务', role: 'normal', minScore: 0, maxScore: 2 },
          { id: 'T2', name: '标准开发', description: '常规编码、单测、普通修复与较复杂任务', role: 'normal', minScore: 2, maxScore: null },
          { id: 'T4', name: '审查验收', description: '代码审查、安全审计、交叉验证', role: 'review', minScore: null, maxScore: null },
        ]),
      }),
      fast: Object.freeze({
        label: '极速两档',
        description: '快速 / 深度（审查任务走最高档）',
        tiers: Object.freeze([
          { id: 'T1', name: '快速处理', description: '日常小任务，优先低成本快速模型', role: 'normal', minScore: 0, maxScore: 2.5 },
          { id: 'T3', name: '深度攻坚', description: '复杂实现、架构设计、疑难排错', role: 'normal', minScore: 2.5, maxScore: null },
        ]),
      }),
    })

    const SKELETON_BY_ID = Object.freeze(Object.fromEntries(DEFAULT_TIER_SKELETON.map(entry => [entry.id, entry])))

    function coerceScore(value, fallback = null) {
      if (value === null || value === undefined || value === '') return fallback
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) return fallback
      return round(n)
    }

    function coerceMaxScore(value, minScore, fallback = null) {
      // `undefined`/`''` mean "not provided" (v1 tier maps, partial overrides) and
      // fall back to the inherited bound. `null` is an explicit "no upper limit"
      // and must not be replaced by the inherited bound.
      if (value === undefined || value === '') return fallback
      if (value === null) return null
      const n = Number(value)
      if (!Number.isFinite(n) || n <= minScore) return fallback
      return round(n)
    }

    /**
     * Filter and normalize a DSH route array. Invalid entries are dropped.
     * @param {unknown} list
     * @param {Array<Record<string, any>>} [fallback]
     */
    function sanitizeDshRoutes(list, fallback = []) {
      if (!Array.isArray(list)) return fallback.map(route => ({ ...route }))
      const out = []
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const provider = cleanText(item.provider)
        const model = cleanText(item.model)
        if (!provider || !model) continue
        const route = { provider, model }
        const effort = cleanText(item.reasoningEffort)
        if (effort) route.reasoningEffort = effort
        const note = cleanText(item.note)
        if (note) route.note = note
        out.push(route)
      }
      return out
    }

    /**
     * Filter and normalize a local CLI route array. Unknown backends are dropped.
     * @param {unknown} list
     * @param {Array<Record<string, any>>} [fallback]
     */
    function sanitizeCliRoutes(list, fallback = []) {
      if (!Array.isArray(list)) return fallback.map(route => ({ ...route }))
      const out = []
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const backend = cleanText(item.backend)
        if (!TIER_CLI_BACKENDS.includes(backend)) continue
        const route = { backend }
        const model = cleanText(item.model)
        if (model) route.model = model
        const effort = cleanText(item.effort)
        if (effort) route.effort = effort
        const note = cleanText(item.note)
        if (note) route.note = note
        out.push(route)
      }
      return out
    }

    function entryName(entry, id) {
      return cleanText(entry?.name, MAX_TIER_NAME) || cleanText(entry?.label, MAX_TIER_NAME) || id
    }

    const KNOWN_TIER_KEYS = new Set([
      'name', 'label', 'description', 'role', 'minScore', 'maxScore',
      'preferBackend', 'escalateTo', 'dsh', 'cli', 'toolPolicies',
    ])
    const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

    /**
     * Keep forward-compatible fields that this build does not know about, so a
     * newer config saved by a newer build is not silently downgraded. `label` is a
     * v1 alias that is migrated into `name` and therefore not preserved.
     * @param {unknown} raw
     * @returns {Record<string, unknown>}
     */
    function pickTierExtras(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const extras = {}
      for (const [key, value] of Object.entries(raw)) {
        if (KNOWN_TIER_KEYS.has(key) || UNSAFE_OBJECT_KEYS.has(key)) continue
        extras[key] = value
      }
      return extras
    }

    function normalizeOne(id, raw, fallback, warnings) {
      const base = (fallback && fallback[id]) || SKELETON_BY_ID[id] || {}
      const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
      const extras = pickTierExtras(src)
      const roleRaw = src.role === 'review' ? 'review' : (src.role === 'normal' ? 'normal' : base.role)
      const role = roleRaw === 'review' ? 'review' : 'normal'
      const name = entryName({ name: src.name ?? src.label ?? base.name }, id)
      const description = cleanText(src.description ?? base.description, 160)
      const minScore = role === 'review' ? null : coerceScore(src.minScore, coerceScore(base.minScore, 0))
      const maxScore = role === 'review'
        ? null
        : coerceMaxScore(src.maxScore, minScore, coerceMaxScore(base.maxScore, minScore, null))
      const preferBackend = PREFER_BACKENDS.includes(src.preferBackend)
        ? src.preferBackend
        : (PREFER_BACKENDS.includes(base.preferBackend) ? base.preferBackend : 'auto')
      const dshRaw = src.dsh !== undefined ? src.dsh : base.dsh
      const cliRaw = src.cli !== undefined ? src.cli : base.cli
      const dsh = sanitizeDshRoutes(dshRaw, [])
      const cli = sanitizeCliRoutes(cliRaw, [])
      if (Array.isArray(dshRaw) && dsh.length < dshRaw.length) {
        warnings.push(`档位「${name}」有 ${dshRaw.length - dsh.length} 条 DSH 路由缺少 provider/model，已忽略`)
      }
      if (Array.isArray(cliRaw) && cli.length < cliRaw.length) {
        warnings.push(`档位「${name}」有 ${cliRaw.length - cli.length} 条 CLI 路由后端无效，已忽略`)
      }
      const escalateTo = src.escalateTo !== undefined ? src.escalateTo : base.escalateTo
      const toolPolicies = normalizeToolPolicy(src.toolPolicies ?? base.toolPolicies)
      return {
        ...extras,
        name,
        description,
        role,
        minScore,
        maxScore,
        preferBackend,
        escalateTo: escalateTo === null ? null : (typeof escalateTo === 'string' ? escalateTo : undefined),
        dsh,
        cli,
        ...(toolPolicies ? { toolPolicies } : {}),
      }
    }

    /**
     * Sort tier entries by score: normal tiers ascending, review tiers last.
     * @param {Record<string, any>} tiers
     * @returns {Array<[string, any]>}
     */
    function sortTierEntries(tiers) {
      const entries = Object.entries(tiers && typeof tiers === 'object' ? tiers : {})
        .filter(([, entry]) => entry && typeof entry === 'object')
      entries.sort((a, b) => {
        const aReview = a[1].role === 'review'
        const bReview = b[1].role === 'review'
        if (aReview !== bReview) return aReview ? 1 : -1
        if (aReview && bReview) return a[0].localeCompare(b[0])
        const aMin = Number.isFinite(a[1].minScore) ? a[1].minScore : Number.POSITIVE_INFINITY
        const bMin = Number.isFinite(b[1].minScore) ? b[1].minScore : Number.POSITIVE_INFINITY
        if (aMin !== bMin) return aMin - bMin
        return a[0].localeCompare(b[0])
      })
      return entries
    }

    /** @param {Record<string, any>} tiers */
    function sortedNormalTiers(tiers) {
      return sortTierEntries(tiers).filter(([, entry]) => entry.role !== 'review')
    }

    /** @param {Record<string, any>} tiers */
    function tierCount(tiers) {
      return Object.keys(tiers && typeof tiers === 'object' ? tiers : {}).length
    }

    /** @param {string} id @param {Record<string, any>} tiers */
    function isReviewTier(id, tiers) {
      return tiers?.[id]?.role === 'review'
    }

    /**
     * Coarse capability band used by model scoring and CLI ordering.
     * @param {string} id
     * @param {Record<string, any>} tiers
     * @returns {'light'|'standard'|'heavy'|'review'}
     */
    function tierBand(id, tiers) {
      if (isReviewTier(id, tiers)) return 'review'
      const normals = sortedNormalTiers(tiers)
      const index = normals.findIndex(([tierId]) => tierId === id)
      if (index < 0) return 'standard'
      // A single normal tier is both the lowest and the highest tier; score the
      // catch-all as balanced instead of arbitrarily picking the 'light' path.
      if (normals.length === 1) return 'standard'
      if (index === 0) return 'light'
      if (index === normals.length - 1) return 'heavy'
      return 'standard'
    }

    /**
     * Map an arbitrary tier id to the legacy T1-T4 key used by `model-score`.
     * @param {string} id
     * @param {Record<string, any>} tiers
     */
    function tierKeyForScoring(id, tiers) {
      if (tiers && typeof tiers === 'object' && tiers[id]) return BAND_SCORE_KEY[tierBand(id, tiers)]
      return BAND_SCORE_KEY[id] ? id : 'T2'
    }

    /**
     * Next normal tier by score order, or null at the top.
     * @param {string} id
     * @param {Record<string, any>} tiers
     */
    function nextNormalTier(id, tiers) {
      const normals = sortedNormalTiers(tiers)
      const index = normals.findIndex(([tierId]) => tierId === id)
      if (index < 0) return null
      return normals[index + 1]?.[0] ?? null
    }

    /**
     * Compute the score range for a normal tier placed after the current highest
     * normal tier. When that tier is unbounded it must be narrowed to make room;
     * the returned `narrowLastTo` tells the caller which upper bound to write.
     * The caller is responsible for inserting the new tier.
     * @param {Record<string, any>} tiers
     * @param {string|null} [excludeId] tier being moved to the top
     * @returns {{ minScore: number, lastId: string|null, narrowLastTo: number|null }}
     */
    function nextTopRange(tiers, excludeId = null) {
      const others = { ...(tiers && typeof tiers === 'object' ? tiers : {}) }
      if (excludeId) delete others[excludeId]
      const normals = sortedNormalTiers(others)
      const lastId = normals[normals.length - 1]?.[0] || null
      const last = lastId ? others[lastId] : null
      if (!last) return { minScore: 0, lastId: null, narrowLastTo: null }
      if (Number.isFinite(last.maxScore)) {
        return { minScore: last.maxScore, lastId, narrowLastTo: null }
      }
      const minScore = round((Number(last.minScore) || 0) + 1)
      return { minScore, lastId, narrowLastTo: minScore }
    }

    /**
     * Resolve a tier reference by id or display name (case-insensitive).
     * @param {unknown} ref
     * @param {Record<string, any>} tiers
     * @returns {string|null}
     */
    function resolveTierRef(ref, tiers) {
      const key = cleanText(ref)
      if (!key || !tiers || typeof tiers !== 'object') return null
      if (tiers[key]) return key
      const needle = key.toLowerCase()
      for (const [id, entry] of Object.entries(tiers)) {
        if (id.toLowerCase() === needle) return id
        if (entryName(entry, id).toLowerCase() === needle) return id
      }
      return null
    }

    function repairRanges(entries, warnings) {
      const normals = sortedNormalTiers(entries)
      for (let i = 1; i < normals.length; i += 1) {
        const prev = normals[i - 1][1]
        const current = normals[i][1]
        if (prev.maxScore !== null && current.minScore >= prev.maxScore) continue
        warnings.push(`档位「${prev.name}」与「${current.name}」的分数区间重叠，已自动收窄`)
        // A bounded previous tier already has a usable boundary. An unbounded one
        // must be narrowed here as well, otherwise it keeps swallowing the current
        // tier's range and the overlap is never actually repaired.
        const boundary = prev.maxScore !== null
          ? prev.maxScore
          : (current.minScore > prev.minScore ? current.minScore : round(prev.minScore + 1))
        prev.maxScore = boundary
        current.minScore = boundary
        if (current.maxScore !== null && current.maxScore <= boundary) current.maxScore = null
      }
    }

    function uniqueNames(entries, warnings) {
      const seen = new Map()
      for (const [id, entry] of sortTierEntries(entries)) {
        const key = entry.name.toLowerCase()
        if (!key) {
          warnings.push(`档位 ${id} 的名称不能为空，已使用 id 代替`)
          entry.name = id
          continue
        }
        if (seen.has(key)) {
          warnings.push(`档位名称重复：「${entry.name}」，已自动改为「${entry.name}（${id}）」`)
          entry.name = `${entry.name}（${id}）`.slice(0, MAX_TIER_NAME)
        }
        seen.set(entry.name.toLowerCase(), id)
      }
    }

    function resolveEscalations(entries, warnings) {
      const normals = sortedNormalTiers(entries)
      for (const [id, entry] of sortTierEntries(entries)) {
        if (entry.role === 'review') {
          if (entry.escalateTo !== undefined && entry.escalateTo !== null) {
            if (!entries[entry.escalateTo] || entry.escalateTo === id) {
              warnings.push(`档位「${entry.name}」的升阶目标不存在，已清除`)
              entry.escalateTo = null
            }
          } else {
            entry.escalateTo = null
          }
          continue
        }
        const nextId = normals.findIndex(([tierId]) => tierId === id) >= 0
          ? nextNormalTier(id, entries)
          : null
        if (entry.escalateTo === undefined) {
          entry.escalateTo = nextId
          continue
        }
        if (entry.escalateTo === null) continue
        if (!entries[entry.escalateTo] || entry.escalateTo === id) {
          warnings.push(`档位「${entry.name}」的升阶目标不存在，已改为${nextId ? `「${entries[nextId].name}」` : '无'}`)
          entry.escalateTo = nextId
        }
      }
    }

    /**
     * Normalize a tier map into the current schema.
     *
     * - `authoritative: true` uses exactly the supplied ids (removed tiers stay removed).
     * - `authoritative: false` merges supplied overrides over `baseTiers` by id.
     * - Invalid input falls back to `baseTiers`, then to the built-in skeleton.
     *
     * `issues` are blocking problems that cannot be repaired safely (for example a
     * map without any normal tier). `warnings` describe problems that were already
     * repaired automatically (overlaps, duplicate names, dropped routes, ...).
     *
     * @param {unknown} input
     * @param {{ authoritative?: boolean, baseTiers?: Record<string, any> }} [options]
     * @returns {{ tiers: Record<string, any>, issues: string[], warnings: string[] }}
     */
    function normalizeTierEntries(input, { authoritative = false, baseTiers = null } = {}) {
      const issues = []
      const warnings = []
      const fallback = baseTiers && typeof baseTiers === 'object'
        ? baseTiers
        : Object.fromEntries(DEFAULT_TIER_SKELETON.map(entry => [entry.id, { ...entry }]))
      const source = input && typeof input === 'object' && !Array.isArray(input) ? input : null

      let ids = []
      if (!source) {
        if (input !== undefined) warnings.push('档位配置无效，已恢复默认档位')
        ids = Object.keys(fallback)
      } else if (authoritative) {
        ids = Object.keys(source)
      } else {
        ids = [...new Set([...Object.keys(fallback), ...Object.keys(source)])]
      }

      if (ids.length === 0) {
        warnings.push('档位配置为空，已使用默认档位')
        ids = Object.keys(fallback)
      }
      if (ids.length > MAX_TIERS) {
        warnings.push(`档位数量不能超过 ${MAX_TIERS} 个，多余的档位已忽略`)
        ids = ids.slice(0, MAX_TIERS)
      }

      const entries = {}
      for (const id of ids) {
        if (!TIER_ID_RE.test(id)) {
          warnings.push(`档位 id「${id}」无效：需以字母开头，仅含字母、数字、- 或 _，已忽略`)
          continue
        }
        const raw = source && Object.prototype.hasOwnProperty.call(source, id) ? source[id] : undefined
        const base = fallback[id]
        entries[id] = normalizeOne(id, raw ?? base ?? {}, fallback, warnings)
      }

      if (Object.keys(entries).length === 0) {
        warnings.push('档位配置为空，已恢复默认档位')
        for (const [id, entry] of Object.entries(fallback)) entries[id] = normalizeOne(id, entry, fallback, warnings)
      }

      uniqueNames(entries, warnings)
      repairRanges(entries, warnings)
      resolveEscalations(entries, warnings)

      const normalCount = Object.values(entries).filter(entry => entry.role !== 'review').length
      if (normalCount === 0) {
        issues.push('至少需要保留一个普通（非审查）档位')
        const replacement = Object.fromEntries(
          Object.entries(fallback).map(([id, entry]) => [id, normalizeOne(id, entry, fallback, [])]),
        )
        uniqueNames(replacement, [])
        repairRanges(replacement, [])
        resolveEscalations(replacement, [])
        return { tiers: replacement, issues, warnings }
      }

      return { tiers: entries, issues, warnings }
    }

    /**
     * Strict structural validation over an already-normalized tier map.
     * @param {Record<string, any>} tiers
     * @returns {string[]}
     */
    function validateTierEntries(tiers) {
      const issues = []
      if (!tiers || typeof tiers !== 'object' || Array.isArray(tiers)) {
        return ['档位配置必须是对象（键为档位 id）']
      }
      const entries = Object.entries(tiers)
      if (entries.length === 0) return ['至少需要保留一个普通档位']
      if (entries.length > MAX_TIERS) issues.push(`档位数量不能超过 ${MAX_TIERS} 个`)

      const names = new Set()
      let normalCount = 0
      for (const [id, entry] of entries) {
        if (!TIER_ID_RE.test(id)) issues.push(`档位 id「${id}」无效`)
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          issues.push(`档位 ${id} 的配置无效`)
          continue
        }
        const name = cleanText(entry.name, MAX_TIER_NAME)
        if (!name) issues.push(`档位 ${id} 的名称不能为空`)
        const nameKey = name.toLowerCase()
        if (nameKey && names.has(nameKey)) issues.push(`档位名称重复：「${name}」`)
        names.add(nameKey)
        if (entry.role !== 'review') {
          normalCount += 1
          if (!Number.isFinite(entry.minScore) || entry.minScore < 0) {
            issues.push(`档位「${name || id}」的分数下限无效`)
          }
          if (entry.maxScore !== null && (!Number.isFinite(entry.maxScore) || entry.maxScore <= entry.minScore)) {
            issues.push(`档位「${name || id}」的分数上限必须大于下限`)
          }
        }
        if (!PREFER_BACKENDS.includes(entry.preferBackend)) {
          issues.push(`档位「${name || id}」的执行端倾向无效`)
        }
        if (entry.escalateTo !== null && entry.escalateTo !== undefined) {
          if (!tiers[entry.escalateTo] || entry.escalateTo === id) {
            issues.push(`档位「${name || id}」的升阶目标无效`)
          }
        }
        if (!Array.isArray(entry.dsh) || !Array.isArray(entry.cli)) {
          issues.push(`档位「${name || id}」的路由链格式无效`)
        }
      }
      if (normalCount === 0) issues.push('至少需要保留一个普通（非审查）档位')

      const normals = sortedNormalTiers(tiers)
      for (let i = 1; i < normals.length; i += 1) {
        const prev = normals[i - 1][1]
        const current = normals[i][1]
        if (prev.maxScore === null || current.minScore < prev.maxScore) {
          issues.push(`档位「${prev.name}」与「${current.name}」的分数区间重叠`)
        }
      }
      return issues
    }

    /**
     * Apply a layout preset while preserving routes for tiers with the same id.
     * New ids clone the closest existing tier's routing chain.
     * @param {Record<string, any>} tiers
     * @param {'default'|'compact'|'fast'|string} key
     * @returns {Record<string, any>}
     */
    function applyTierLayoutPreset(tiers, key) {
      const preset = TIER_LAYOUT_PRESETS[key]
      if (!preset) return clone(tiers || {})
      const current = tiers && typeof tiers === 'object' ? tiers : {}
      const currentEntries = sortTierEntries(current)
      const fallbackSeed = currentEntries.find(([, entry]) => entry.role !== 'review')?.[1] || currentEntries[0]?.[1] || null
      const next = {}
      for (const meta of preset.tiers) {
        const existing = current[meta.id]
        const seed = existing || fallbackSeed
        next[meta.id] = {
          ...(existing ? pickTierExtras(existing) : {}),
          ...meta,
          ...(seed ? {
            preferBackend: seed.preferBackend,
            dsh: clone(seed.dsh || []),
            cli: clone(seed.cli || []),
          } : { preferBackend: 'auto', dsh: [], cli: [] }),
          escalateTo: undefined,
        }
      }
      const normals = sortedNormalTiers(next)
      normals.forEach(([id], index) => {
        next[id].escalateTo = normals[index + 1]?.[0] ?? null
      })
      for (const entry of Object.values(next)) {
        if (entry.role === 'review') entry.escalateTo = null
      }
      return next
    }

    /**
     * Pure route-editing helpers shared by the browser UI and unit tests.
     *
     * Keeping normalization, duplicate detection, and list movement outside the
     * React component makes the "add DSH model route" flow easier to maintain and
     * lets drag-and-drop reordering be tested without a DOM.
     * @module dsh-agent-router/lib/route-edit
     */

    /** Empty DSH route draft used by the add form. */
    const EMPTY_DSH_ROUTE_INPUT = Object.freeze({
      provider: '',
      model: '',
      reasoningEffort: '',
      note: '',
    })

    /**
     * Normalize a raw add-form value into a route entry.
     * Returns null when provider or model is empty after trimming.
     * @param {{ provider?: string, model?: string, reasoningEffort?: string, note?: string }} input
     */
    function normalizeDshRouteInput(input) {
      const provider = String(input?.provider ?? '').trim()
      const model = String(input?.model ?? '').trim()
      if (!provider || !model) return null
      const reasoningEffort = String(input?.reasoningEffort ?? '').trim()
      const note = String(input?.note ?? '').trim()
      return {
        provider,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(note ? { note } : {}),
      }
    }

    /**
     * Whether the same provider/model/effort route already exists in a tier chain.
     * @param {Array<Record<string, any>>} list
     * @param {{ provider: string, model: string, reasoningEffort?: string }} route
     */
    function hasDshRoute(list, route) {
      if (!Array.isArray(list) || !route) return false
      return list.some(item => item
        && item.provider === route.provider
        && item.model === route.model
        && (item.reasoningEffort || '') === (route.reasoningEffort || ''))
    }

    /**
     * Append a normalized route unless an identical entry already exists.
     * @param {Array<Record<string, any>>} list
     * @param {{ provider: string, model: string, reasoningEffort?: string, note?: string } | null} route
     * @returns {{ list: Array<Record<string, any>>, added: boolean }}
     */
    function appendDshRoute(list, route) {
      const current = Array.isArray(list) ? list : []
      if (!route || hasDshRoute(current, route)) {
        return { list: current, added: false }
      }
      return { list: [...current, route], added: true }
    }

    /**
     * Move an item inside a list, clamping the target index. Returns a new array.
     * @param {Array<any>} list
     * @param {number} from
     * @param {number} to
     */
    function moveListItem(list, from, to) {
      if (!Array.isArray(list)) return []
      const source = Number(from)
      const target = Number(to)
      if (!Number.isInteger(source) || !Number.isInteger(target)) return list.slice()
      if (source < 0 || source >= list.length) return list.slice()
      const clamped = Math.max(0, Math.min(list.length - 1, target))
      if (source === clamped) return list.slice()
      const copy = list.slice()
      const [item] = copy.splice(source, 1)
      copy.splice(clamped, 0, item)
      return copy
    }

    /**
     * Limited diagnostics built from the older `getState` endpoint.
     *
     * A link-installed plugin can ship a newer browser bundle while the DSH Host
     * process still runs an older RPC contract. Instead of surfacing a raw
     * `HTTP 404` for `diagnose`, the UI shows this degraded report plus a clear
     * "restart DSH" instruction.
     * @module dsh-agent-router/lib/diagnose-fallback
     */

    function check(id, status, message, hint) {
      return { id, status, message, ...(hint ? { hint } : {}) }
    }

    /**
     * @param {Record<string, any>} state Result of the legacy `getState` RPC.
     * @returns {{
     *   ok: boolean,
     *   status: 'warn',
     *   checks: Array<{ id: string, status: 'ok'|'warn'|'fail', message: string, hint?: string }>,
     *   summary: { ok: number, warn: number, fail: number },
     *   suggestions: string[],
     *   degraded: true,
     * }}
     */
    function buildLegacyDoctorReport(state) {
      const checks = []
      const catalog = Array.isArray(state?.catalog) ? state.catalog : []
      const config = state?.config || {}
      const subagent = state?.subagentModelSelection || {}
      const localClis = state?.localClis && typeof state.localClis === 'object' ? state.localClis : {}

      checks.push(check(
        'host-rpc',
        'warn',
        'The running Host has not loaded the diagnose endpoint (HTTP 404).',
        'Fully quit and relaunch DSH so the Host loads the current RPC contract, then run diagnostics again.',
      ))

      checks.push(check(
        'dsh-catalog',
        catalog.length > 0 ? 'ok' : 'fail',
        catalog.length > 0 ? `${catalog.length} DSH provider(s) reachable.` : 'No DSH LLM providers are registered.',
        catalog.length > 0 ? undefined : 'Register at least one provider in DSH, or use local CLI routes only.',
      ))

      if (subagent.available === false) {
        checks.push(check('subagent-model-selection', 'warn', 'DSH subagent-model-selection is not exposed in this build.'))
      } else if (subagent.enabled === false) {
        checks.push(check('subagent-model-selection', 'warn', 'subagent-model-selection-settings is disabled.', 'Enable it and add tier models to allowedModels.'))
      } else {
        const allowed = Array.isArray(subagent.allowedModels) ? subagent.allowedModels.length : 0
        checks.push(check('subagent-model-selection', 'ok', `Enabled with ${allowed} allowed model(s).`))
      }

      const installed = Object.keys(localClis).filter(name => localClis[name]?.installed)
      checks.push(check(
        'local-clis',
        installed.length > 0 ? 'ok' : 'warn',
        installed.length > 0 ? `Installed: ${installed.join(', ')}.` : 'No supported local agent CLI was found on PATH.',
        installed.length > 0 ? undefined : 'Install claude, codex, gemini, opencode, or antigravity (agy), or keep DSH routes in each tier.',
      ))

      checks.push(check(
        'cli-selection',
        'ok',
        config.cliSelection === 'adaptive'
          ? 'CLI selection is adaptive.'
          : 'CLI selection is static.',
      ))

      checks.push(check(
        'local-models',
        'ok',
        config.allowLocalModels === true
          ? 'Local models are enabled; route details need the full diagnose endpoint.'
          : 'Local/self-hosted models are disabled (default).',
      ))

      checks.push(check(
        'cost-meter',
        'ok',
        state?.costMeter?.available ? 'dsh-cost-meter linked.' : 'dsh-cost-meter is not installed (optional).',
      ))

      const summary = { ok: 0, warn: 0, fail: 0 }
      for (const item of checks) summary[item.status] = (summary[item.status] ?? 0) + 1
      return {
        ok: summary.fail === 0,
        status: 'warn',
        checks,
        summary,
        suggestions: checks.filter(item => item.hint && item.status !== 'ok').map(item => item.hint),
        degraded: true,
      }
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
        let mountDisposer = null
        let disposed = false
        async function callRemote(method, args = {}) {
          const remote = ctx.get('remote')
          if (!remote || typeof remote.$mount !== 'function') {
            throw new Error(t('remote_unavailable'))
          }
          if (mounting === null) {
            mounting = remote.$mount({
              package: PACKAGE,
              descriptors: descriptorsFor(PACKAGE, RPC_ENDPOINTS),
            }).then((dispose) => {
              if (disposed) {
                if (typeof dispose === 'function') void dispose()
                return null
              }
              mountDisposer = typeof dispose === 'function' ? dispose : null
              return mountDisposer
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

        function buildSmartDraftFromLive(baseDraft, state) {
          const next = cloneConfig(baseDraft)
          const catalog = Array.isArray(state?.catalog) ? state.catalog : []
          const clis = state?.localClis || {}
          const cliModels = state?.cliModels || {}

          for (const tier of Object.keys(next.tiers || {})) {
            if (!next.tiers[tier]) continue
            const band = tierBand(tier, next.tiers)
            const scoringTier = tierKeyForScoring(tier, next.tiers)
            const scored = []
            for (const p of catalog) {
              for (const m of p.models || []) {
                const s = scoreModelForTier(m.id, scoringTier)
                if (s > -50) scored.push({ provider: p.id, model: m.id, score: s })
              }
            }
            scored.sort((a, b) => b.score - a.score)
            if (scored.length > 0) {
              next.tiers[tier].dsh = scored.slice(0, 4).map((x) => ({
                provider: x.provider,
                model: x.model,
                note: 'Auto-matched (' + tier + ')',
              }))
            }

            const matchedCli = []
            const order = band === 'light'
              ? ['gemini', 'antigravity', 'claude', 'opencode', 'codex']
              : (band === 'standard'
                ? ['codex', 'antigravity', 'opencode', 'claude', 'gemini']
                : ['claude', 'antigravity', 'codex', 'gemini', 'opencode'])
            for (const b of order) {
              if (!clis[b]?.installed) continue
              const avail = Array.isArray(cliModels[b]?.models) ? cliModels[b].models : []
              let pickedModel = ''
              if (avail.length > 0) {
                const ranked = avail
                  .map((mid) => ({ mid, score: scoreModelForTier(mid, scoringTier) }))
                  .sort((a, b2) => b2.score - a.score)
                pickedModel = ranked[0]?.mid || ''
              }
              matchedCli.push({
                backend: b,
                ...(pickedModel ? { model: pickedModel } : {}),
                ...(b === 'claude' && band === 'light' ? { effort: 'low' } : {}),
                ...(b === 'claude' && (band === 'heavy' || band === 'review') ? { effort: 'high' } : {}),
              })
            }
            if (matchedCli.length > 0) {
              next.tiers[tier].cli = matchedCli
            }
          }
          return next
        }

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

        function RowConfigSection(props) {
          if (props?.view === 'summary') {
            return h(RouterSummary, null)
          }
          return h(RouterEditor, null)
        }

        function safeJsonParse(raw) {
          if (!raw) return null
          if (typeof raw === 'object') return raw
          try { return JSON.parse(String(raw)) } catch { return null }
        }

        function RouterGenericToolView(toolName) {
          return function GenericRouterToolView(props) {
            const [open, setOpen] = typeof props?.useDisclosure === 'function'
              ? props.useDisclosure(false)
              : useState(false)
            const phase = props?.phase
            const block = props?.block || {}
            const callObj = phase === 'result' ? (block.call || {}) : block
            const args = safeJsonParse(callObj.args?.object || callObj.args) || {}
            const resultVal = phase === 'result' ? safeJsonParse(block.value ?? block.result) : null
            const status = phase === 'preparing' || phase === 'start'
              ? 'running'
              : (resultVal?.ok === false ? 'failed' : 'completed')
            const tier = resultVal?.classification?.tier || resultVal?.tier || args.tier || 'auto'
            const title = toolName === 'router_plan'
              ? (args.task || 'router_plan')
              : (toolName === 'router_status'
                  ? (args.action || 'router_status')
                  : (args.run_id || args.message || 'router_continue'))
            const summary = toolName === 'router_plan'
              ? (Array.isArray(resultVal?.candidates) ? resultVal.candidates.length + ' candidates' : '')
              : (toolName === 'router_status'
                  ? (resultVal?.status || '')
                  : (resultVal?.targetId || resultVal?.sessionId || ''))

            return h('div', { className: 'dar-tv' },
              h('style', null, CSS),
              h('div', { className: 'dar-tv-head', onClick: () => setOpen(!open) },
                h('div', { className: 'dar-row' },
                  h('span', { className: 'dar-badge ' + (status === 'completed' ? 'ok' : (status === 'failed' ? 'warn' : 'off')) }, tier),
                  h('strong', { style: { fontSize: '12px' } }, String(title).slice(0, 80)),
                  summary ? h('span', { className: 'dar-sub' }, String(summary)) : null),
                h('div', { className: 'dar-row' },
                  h('span', { className: 'dar-badge off' }, toolName),
                  h('span', { className: 'dar-badge ' + (status === 'completed' ? 'ok' : (status === 'failed' ? 'warn' : 'off')) }, status))),
              open && resultVal
                ? h('pre', { className: 'dar-tv-pre' },
                    resultVal.ok === false
                      ? (resultVal.error || JSON.stringify(resultVal, null, 2))
                      : JSON.stringify(resultVal, null, 2))
                : null)
          }
        }

        const RouterPlanToolView = RouterGenericToolView('router_plan')
        const RouterContinueToolView = RouterGenericToolView('router_continue')
        const RouterStatusToolView = RouterGenericToolView('router_status')

        function RouterDispatchToolView(props) {
          const [open, setOpen] = typeof props?.useDisclosure === 'function'
            ? props.useDisclosure(false)
            : useState(false)
          const phase = props?.phase
          const block = props?.block || {}
          const callObj = phase === 'result' ? (block.call || {}) : block
          const args = safeJsonParse(callObj.args?.object || callObj.args) || {}
          const resultVal = phase === 'result' ? safeJsonParse(block.value ?? block.result) : null
          const tier = resultVal?.tier || args.tier || 'auto'
          const routeLabel = resultVal?.route
            || (resultVal?.backend ? resultVal.backend + (resultVal.model ? '/' + resultVal.model : '') : (args.backend || 'auto'))
          const status = phase === 'preparing' || phase === 'start'
            ? 'running'
            : (resultVal?.mode === 'cli-async' || resultVal?.mode === 'dsh-subagent'
                ? (resultVal.status || 'dispatched')
                : (resultVal?.ok === false ? 'failed' : 'completed'))

          return h('div', { className: 'dar-tv' },
            h('style', null, CSS),
            h('div', { className: 'dar-tv-head', onClick: () => setOpen(!open) },
              h('div', { className: 'dar-row' },
                h('span', { className: 'dar-badge ' + (status === 'completed' ? 'ok' : (status === 'failed' ? 'warn' : 'off')) }, tier),
                h('strong', { style: { fontSize: '12px' } }, args.description || 'router_dispatch'),
                h('span', { className: 'dar-sub' }, routeLabel + (resultVal?.durationMs ? ' · ' + resultVal.durationMs + 'ms' : ''))),
              h('div', { className: 'dar-row' },
                resultVal?.worktreeDiff?.branch
                  ? h('span', { className: 'dar-badge off' }, resultVal.worktreeDiff.branch)
                  : null,
                h('span', { className: 'dar-badge ' + (status === 'completed' ? 'ok' : (status === 'failed' ? 'warn' : 'off')) }, status))),
            open && resultVal
              ? h('pre', { className: 'dar-tv-pre' },
                  resultVal.ok === false
                    ? (resultVal.error || JSON.stringify(resultVal, null, 2))
                    : (resultVal.output ? String(resultVal.output).slice(0, 2500) : JSON.stringify(resultVal, null, 2)))
              : null)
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
            ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key: 'router_dispatch',
              locale: PACKAGE,
            }, RouterDispatchToolView)),
            ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key: 'router_plan',
              locale: PACKAGE,
            }, RouterPlanToolView)),
            ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key: 'router_continue',
              locale: PACKAGE,
            }, RouterContinueToolView)),
            ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key: 'router_status',
              locale: PACKAGE,
            }, RouterStatusToolView)),
          ]
          return () => {
            disposed = true
            if (typeof mountDisposer === 'function') {
              void mountDisposer()
              mountDisposer = null
            }
            for (const dispose of disposers) dispose?.()
          }
        }, 'dsh-agent-router: plugin detail routing editor')

      },
    }
  },
})
