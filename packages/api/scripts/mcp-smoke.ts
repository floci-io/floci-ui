/**
 * Starts floci-mcp the way an agent does and checks the handshake.
 *
 *   bun run scripts/mcp-smoke.ts <command> [args...]
 *   bun run scripts/mcp-smoke.ts node npm/floci-mcp.js
 *   bun run scripts/mcp-smoke.ts docker run -i --rm floci/floci-mcp
 *   bun run scripts/mcp-smoke.ts --http <port> node npm/floci-mcp.js --http --port <port>
 *
 * Over stdio it sends initialize and tools/list, and fails unless every line on
 * stdout is a JSON-RPC 2.0 message and the full set of tools is listed. With
 * --http it waits for the command to serve http://localhost:<port>/mcp, sends the
 * same two requests over Streamable HTTP, and checks that a request from a
 * browser origin it does not trust is refused. No emulator is needed: listing
 * the tools makes no cloud call.
 */
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

const EXPECTED_TOOLS = [
    'connection_info', 'create_resource', 'delete_resource', 'describe_service', 'find_resources', 'floci_status', 'get_resource',
    'list_resources', 'list_services', 'run_action', 'update_resource', 'update_tags',
]
const TIMEOUT_MS = 60_000
const INITIALIZE = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'mcp-smoke', version: '1'}},
}
const LIST_TOOLS = {jsonrpc: '2.0', id: 2, method: 'tools/list'}

type Message = {
    jsonrpc?: unknown
    id?: number
    result?: {serverInfo?: {name: string; version: string}; tools?: {name: string}[]}
    error?: unknown
}

let argv = process.argv.slice(2)
let httpPort: number | undefined
if (argv[0] === '--http') {
    httpPort = Number(argv[1])
    argv = argv.slice(2)
}
const [command, ...args] = argv
if (!command || (httpPort !== undefined && !Number.isInteger(httpPort))) {
    console.error('usage: mcp-smoke.ts [--http <port>] <command> [args...]')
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

const succeed = (): never => {
    clearTimeout(timer)
    child.removeAllListeners('exit')
    child.kill()
    process.exit(0)
}

/** A JSON-RPC 2.0 response, or a failure naming what arrived instead. */
function response(text: string, where: string): Message {
    let message: Message
    try {
        message = JSON.parse(text)
    } catch {
        return fail(`${where} carried something that is not JSON-RPC: ${text.slice(0, 200)}`)
    }
    if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') {
        return fail(`${where} carried JSON that is not a JSON-RPC 2.0 message: ${text.slice(0, 200)}`)
    }
    if (message.error) return fail(`the server answered an error: ${JSON.stringify(message.error)}`)
    return message
}

function checkTools(message: Message): void {
    const tools = (message.result?.tools ?? []).map((tool) => tool.name).sort()
    const missing = EXPECTED_TOOLS.filter((name) => !tools.includes(name))
    if (missing.length > 0) fail(`tools missing: ${missing.join(', ')} (listed: ${tools.join(', ')})`)
    console.log(`${tools.length} tools: ${tools.join(', ')}`)
}

if (httpPort === undefined) {
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    createInterface({input: child.stdout}).on('line', (line) => {
        const message = response(line, 'stdout')
        if (message.id === 1) {
            const info = message.result?.serverInfo
            console.log(`server ${info?.name} ${info?.version}`)
            send({jsonrpc: '2.0', method: 'notifications/initialized'})
            send(LIST_TOOLS)
        } else if (message.id === 2) {
            checkTools(message)
            succeed()
        } else if (message.id !== undefined) {
            fail(`stdout carried a response to nothing that was sent: ${line.slice(0, 200)}`)
        }
    })
    send(INITIALIZE)
} else {
    child.stdout.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    const url = `http://localhost:${httpPort}/mcp`
    const post = (body: object, headers: Record<string, string> = {}) =>
        fetch(url, {
            method: 'POST',
            headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers},
            body: JSON.stringify(body),
        })

    let started: Response | undefined
    while (!started) {
        started = await post(INITIALIZE).catch(() => undefined)
        if (!started) await new Promise((resolve) => setTimeout(resolve, 250))
    }
    if (!started.ok) fail(`initialize answered HTTP ${started.status}`)
    const info = response(await started.text(), 'the initialize response').result?.serverInfo
    console.log(`server ${info?.name} ${info?.version} on ${url}`)

    const listed = await post(LIST_TOOLS)
    if (!listed.ok) fail(`tools/list answered HTTP ${listed.status}`)
    checkTools(response(await listed.text(), 'the tools/list response'))

    const foreign = await post(LIST_TOOLS, {origin: 'https://untrusted.example'})
    if (foreign.status !== 403) fail(`a request from an untrusted origin answered HTTP ${foreign.status}, not 403`)
    console.log('an untrusted origin is refused (403)')
    succeed()
}
