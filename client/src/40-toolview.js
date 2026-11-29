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
