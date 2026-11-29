/**
 * Legacy config override storage (pre-Profile `state.json` → `config` key).
 *
 * Kept separate from the run ledger so the ledger only owns runs, cooldowns,
 * and route metrics. Writes still go through the ledger's atomic persister so
 * existing `state.json` files remain readable and writable without migration.
 *
 * @module dsh-agent-router/lib/legacy-config
 */

export class LegacyConfigStore {
  /**
   * @param {import('./ledger.js').RouterStore} store
   */
  constructor(store) {
    this.store = store
  }

  getConfig() {
    const config = this.store.state?.config
    return config && typeof config === 'object' ? config : null
  }

  setConfig(config) {
    this.store.state.config = config && typeof config === 'object' ? config : null
    this.store.save()
    return this.store.state.config
  }

  clearConfig() {
    this.store.state.config = null
    this.store.save()
  }
}
