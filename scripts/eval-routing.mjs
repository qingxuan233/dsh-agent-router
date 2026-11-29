#!/usr/bin/env node
/**
 * Offline routing evaluation CLI.
 *
 * Reads the local run ledger and prints a reproducible JSON report (or CSV with
 * `--csv`). No network access, no prompt bodies.
 *
 * Usage: node scripts/eval-routing.mjs [ledger.json] [--csv]
 *
 * @module scripts/eval-routing
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { buildEvalReport, evalReportToCsv } from '../lib/eval-routing.js'
import { defaultLedgerPath } from '../lib/ledger.js'

export function loadLedgerRuns(filePath) {
  if (!filePath || !existsSync(filePath)) return []
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return Array.isArray(parsed?.runs) ? parsed.runs : []
  } catch {
    return []
  }
}

function main() {
  const args = process.argv.slice(2)
  const asCsv = args.includes('--csv')
  const filePath = args.find(arg => !arg.startsWith('--')) || defaultLedgerPath()
  const report = buildEvalReport(loadLedgerRuns(resolve(filePath)))
  if (asCsv) {
    console.log(evalReportToCsv(report))
  } else {
    console.log(JSON.stringify({ ledger: resolve(filePath), ...report }, null, 2))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
