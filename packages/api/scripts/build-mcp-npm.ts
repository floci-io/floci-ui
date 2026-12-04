/**
 * Builds the npm package @floci/mcp into npm/: one Node bundle, no dependencies.
 *
 *   bun run scripts/build-mcp-npm.ts [version]
 *
 * The version is stamped into the bundle (floci-mcp --version) and into
 * npm/package.json; without one the bundle says "dev" and package.json is left alone.
 */
import {chmodSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const version = process.argv[2]
const root = join(import.meta.dir, '..')
const outfile = join(root, 'npm', 'floci-mcp.js')

const result = await Bun.build({
    entrypoints: [join(root, 'src', 'mcp.ts')],
    target: 'node',
    format: 'esm',
    minify: true,
    banner: '#!/usr/bin/env node',
    define: version ? {FLOCI_MCP_VERSION: JSON.stringify(version)} : {},
})
if (!result.success) {
    for (const log of result.logs) console.error(log)
    process.exit(1)
}
writeFileSync(outfile, await result.outputs[0].text())
chmodSync(outfile, 0o755)

if (version) {
    const manifest = join(root, 'npm', 'package.json')
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    pkg.version = version
    writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`)
}
console.log(`npm/floci-mcp.js ${(statSync(outfile).size / 1048576).toFixed(1)} MiB${version ? `, version ${version}` : ''}`)
