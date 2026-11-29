#!/usr/bin/env node
/**
 * Client build: concatenate the browser source parts under `client/src/` and the
 * shared model-scoring module (`lib/model-score.js`) into the committed
 * `client.js` artifact.
 *
 * Zero build dependencies by design. Run `npm run build:client` after editing
 * any file under `client/src/`; `npm run verify` fails when `client.js` drifts.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const read = (rel) => readFileSync(join(root, rel), 'utf8')

function inlineModelScore() {
  const source = read('lib/model-score.js')
  const stripped = source.replace(/^export\s+/gm, '')
  return stripped
    .split(/\r?\n/)
    .map((line) => (line.trim() ? '    ' + line : line))
    .join('\n')
}

function inlineRpcContract() {
  const source = read('lib/rpc-contract.js')
  const stripped = source.replace(/^export\s+/gm, '')
  return stripped
    .split(/\r?\n/)
    .map((line) => (line.trim() ? '    ' + line : line))
    .join('\n')
}

function normalize(text) {
  return text.replace(/\r\n/g, '\n').replace(/\s+$/, '') + '\n'
}

/**
 * Render the committed `client.js` text from source parts.
 * @returns {string}
 */
export function renderClient() {
  const parts = [
    read('client/src/00-prelude.js'),
    inlineRpcContract(),
    inlineModelScore(),
    read('client/src/10-apply.js'),
    read('client/src/20-draft.js'),
    read('client/src/30-ui.js'),
    read('client/src/40-toolview.js'),
    read('client/src/50-mount.js'),
    read('client/src/90-epilogue.js'),
  ]
  return parts.map(normalize).join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  writeFileSync(join(root, 'client.js'), renderClient(), 'utf8')
  console.log('build-client: wrote client.js')
}
