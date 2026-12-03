import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {createMcpServer, type McpServerOptions} from './server'

/** The console API's MCP route, `FLOCI_MCP=false` turns it off. */
export const MCP_PATH = '/api/mcp'

export function mcpEnabledFromEnv(env: Record<string, string | undefined> = process.env): boolean {
    return !/^(0|false|no|off)$/i.test(env.FLOCI_MCP ?? '')
}

/**
 * How long one MCP request may run. emptyBucket waits up to 120 seconds, and
 * Bun drops a connection that has sent nothing for its idle timeout (10 seconds
 * by default), so each MCP request raises it, as the REST route does.
 */
export const MCP_REQUEST_TIMEOUT_SECONDS = 150

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Whether a request may reach the MCP server. Agents and CLIs send no `Origin`.
 * A browser page is let in when its origin is one of the trusted origins, or
 * when it is this server's own origin on a loopback name. Matching the request
 * URL alone is not enough: after DNS rebinding an attacker's hostname resolves
 * to this server, and the page's origin and the Host header then name the same
 * attacker hostname.
 */
export function mcpOriginAllowed(request: Request, trustedOrigins: string[]): boolean {
    const origin = request.headers.get('origin')
    if (!origin) return true
    if (trustedOrigins.includes(origin)) return true
    const own = new URL(request.url)
    return origin === own.origin && LOOPBACK_HOSTS.has(own.hostname)
}

/**
 * One MCP request over Streamable HTTP, stateless: each request gets its own
 * server and transport, so nothing is kept between calls and any instance can
 * answer. Building the server only registers the tools, which is cheap.
 */
export async function handleMcpRequest(request: Request, options: McpServerOptions = {}): Promise<Response> {
    const server = createMcpServer(options)
    const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
    })
    await server.connect(transport)
    try {
        return await transport.handleRequest(request)
    } finally {
        void server.close()
    }
}
