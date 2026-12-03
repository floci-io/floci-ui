import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import {createMcpServer, type McpServerOptions} from './server'

/** The console API's MCP route, `FLOCI_MCP=false` turns it off. */
export const MCP_PATH = '/api/mcp'

export function mcpEnabledFromEnv(env: Record<string, string | undefined> = process.env): boolean {
    return !/^(0|false|no|off)$/i.test(env.FLOCI_MCP ?? '')
}

/**
 * Whether a request may reach the MCP server. A browser sends `Origin` on every
 * cross-site request, so a page on another site (or a DNS-rebound name) is
 * refused unless it is one of the trusted origins; agents and CLIs send none.
 */
export function mcpOriginAllowed(request: Request, trustedOrigins: string[]): boolean {
    const origin = request.headers.get('origin')
    if (!origin) return true
    return origin === new URL(request.url).origin || trustedOrigins.includes(origin)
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
