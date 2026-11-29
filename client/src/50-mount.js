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
