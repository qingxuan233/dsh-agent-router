/**
 * Local agent CLI support barrel.
 *
 * Implementation lives in focused modules under `lib/cli/`; this file keeps the
 * historical `lib/cli-runners.js` import surface stable for Host code, tests,
 * and the CLI integration smoke suite.
 *
 * @module dsh-agent-router/lib/cli-runners
 */

export {
  findOnPath,
  resolveWindowsCmdShim,
  safeReadJson,
  stripJsonc,
  safeReadJsonc,
  safeReadText,
} from './cli/shared.js'

export {
  SUPPORTED_CLIS,
  CLI_BINARIES,
  cliBinaryName,
  probeLocalClis,
  discoverCliModels,
} from './cli/discover.js'

export {
  parseClaudeOutput,
  parseCodexOutput,
  parseGeminiOutput,
  parseOpencodeOutput,
  parseAntigravityOutput,
} from './cli/parsers.js'

export {
  executeCliAgent,
  buildCliInvocation,
} from './cli/invoke.js'
