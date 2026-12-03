/**
 * Starts floci-mcp the way an agent does and checks the handshake over stdio.
 *
 *   bun run scripts/mcp-smoke.ts <command> [args...]
 *   bun run scripts/mcp-smoke.ts node npm/floci-mcp.js
 *   bun run scripts/mcp-smoke.ts docker run -i --rm floci/floci-mcp
 *
 * It sends initialize and tools/list, and fails unless every line on stdout is a
 * JSON-RPC message and the full set of tools is listed. No emulator is needed:
 * listing the tools makes no cloud call.
 */
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

const EXPECTED_TOOLS = [
    'connection_info', 'create_resource', 'delete_resource', 'describe_service', 'floci_status', 'get_resource',
    'list_resources', 'list_services', 'run_action', 'update_resource', 'update_tags',
]
const TIMEOUT_MS = 60_000

const [command, ...args] = process.argv.slice(2)
if (!command) {
    console.error('usage: mcp-smoke.ts <command> [args...]')
    process.exit(2)
}

const child = spawn(command, args, {stdio: ['pipe', 'pipe', 'inherit']})
const fail = (message: string): never => {
    console.error(`mcp-smoke: ${message}`)
    child.kill()
    process.exit(1)
}
const timer = setTimeout(() => fail(`no answer within ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS)
child.on('exit', (code) => fail(`the server exited (code ${code}) before the handshake finished`))

const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
const lines = createInterface({input: child.stdout})
lines.on('line', (line) => {
    let message: {id?: number; result?: {serverInfo?: {name: string; version: string}; tools?: {name: string}[]}; error?: unknown}
    try {
        message = JSON.parse(line)
    } catch {
        return fail(`stdout carried a line that is not JSON-RPC: ${line.slice(0, 200)}`)
    }
    if (message.error) return fail(`the server answered an error: ${JSON.stringify(message.error)}`)
    if (message.id === 1) {
        const info = message.result?.serverInfo
        console.log(`server ${info?.name} ${info?.version}`)
        send({jsonrpc: '2.0', method: 'notifications/initialized'})
        send({jsonrpc: '2.0', id: 2, method: 'tools/list'})
    } else if (message.id === 2) {
        const tools = (message.result?.tools ?? []).map((tool) => tool.name).sort()
        const missing = EXPECTED_TOOLS.filter((name) => !tools.includes(name))
        if (missing.length > 0) return fail(`tools missing: ${missing.join(', ')} (listed: ${tools.join(', ')})`)
        console.log(`${tools.length} tools: ${tools.join(', ')}`)
        clearTimeout(timer)
        child.removeAllListeners('exit')
        child.kill()
        process.exit(0)
    }
})

send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'mcp-smoke', version: '1'}},
})
