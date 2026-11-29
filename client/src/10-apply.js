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
              descriptors: descriptorsFor(PACKAGE, ['getState', 'saveConfig', 'resetConfig', 'clearCooldowns', 'testPlan', 'cancelRun', 'importLegacyConfig']),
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
