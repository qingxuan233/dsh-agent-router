        function buildSmartDraftFromLive(baseDraft, state) {
          const next = cloneConfig(baseDraft)
          const catalog = Array.isArray(state?.catalog) ? state.catalog : []
          const clis = state?.localClis || {}
          const cliModels = state?.cliModels || {}

          for (const tier of TIERS) {
            const scored = []
            for (const p of catalog) {
              for (const m of p.models || []) {
                const s = scoreModelForTier(m.id, tier)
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
            const order = tier === 'T1'
              ? ['gemini', 'antigravity', 'claude', 'opencode', 'codex']
              : (tier === 'T2'
                ? ['codex', 'antigravity', 'opencode', 'claude', 'gemini']
                : ['claude', 'antigravity', 'codex', 'gemini', 'opencode'])
            for (const b of order) {
              if (!clis[b]?.installed) continue
              const avail = Array.isArray(cliModels[b]?.models) ? cliModels[b].models : []
              let pickedModel = ''
              if (avail.length > 0) {
                const ranked = avail
                  .map((mid) => ({ mid, score: scoreModelForTier(mid, tier) }))
                  .sort((a, b2) => b2.score - a.score)
                pickedModel = ranked[0]?.mid || ''
              }
              matchedCli.push({
                backend: b,
                ...(pickedModel ? { model: pickedModel } : {}),
                ...(b === 'claude' && tier === 'T1' ? { effort: 'low' } : {}),
                ...(b === 'claude' && (tier === 'T3' || tier === 'T4') ? { effort: 'high' } : {}),
              })
            }
            if (matchedCli.length > 0) {
              next.tiers[tier].cli = matchedCli
            }
          }
          return next
        }

