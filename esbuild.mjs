import { readFileSync } from 'node:fs'
import { build, context } from 'esbuild'

const production = process.argv.includes('--production')
const version = JSON.parse(readFileSync('cli/package.json', 'utf8')).version

const common = { bundle: true, platform: 'node', target: 'node20', minify: production, logLevel: 'info' }

const extension = {
  ...common,
  entryPoints: ['src/vscode/extension.ts'],
  format: 'cjs',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  sourcemap: !production,
}

// The CLI only needs the core (no AI SDK), so it stays small.
const cli = {
  ...common,
  entryPoints: ['src/cli/bin.ts'],
  format: 'cjs',
  outfile: 'cli/dist/concord.cjs',
  banner: { js: '#!/usr/bin/env node' },
  define: { __VERSION__: JSON.stringify(version) },
}

if (process.argv.includes('--watch')) {
  await (await context(extension)).watch()
  await (await context(cli)).watch()
} else {
  await Promise.all([build(extension), build(cli)])
}
