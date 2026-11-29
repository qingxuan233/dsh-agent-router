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
