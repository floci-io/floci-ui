import dotenv from "dotenv";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { handleMcpRequest, MCP_REQUEST_TIMEOUT_SECONDS, mcpOriginAllowed } from "./mcp/http";
import { createMcpServer } from "./mcp/server";
import { loadEmulatorManifest } from "./service/emulatorManifest";

/** Set at build time (`bun build --define FLOCI_MCP_VERSION='"x.y.z"'`); a source run has none. */
declare const FLOCI_MCP_VERSION: string | undefined;
const VERSION = typeof FLOCI_MCP_VERSION === "string" ? FLOCI_MCP_VERSION : "dev";

const USAGE = `floci-mcp ${VERSION}: the Floci console's cloud adapters as an MCP server

Usage:
  floci-mcp                    stdio, for an agent that starts it
  floci-mcp --http [--port N]  Streamable HTTP on /mcp (PORT, default 4502)
  floci-mcp --version | --help

Emulators are reached at localhost:4566 (AWS), :4577 (Azure), :4588 (GCP) and :4599 (OCI).
FLOCI_EMULATOR_HOST moves them all to another host (the Docker image sets host.docker.internal);
FLOCI_ENDPOINT, AWS_ENDPOINT_URL, FLOCI_AZURE_ENDPOINT, FLOCI_GCP_ENDPOINT and FLOCI_OCI_ENDPOINT
name one endpoint each. FLOCI_CLOUD offers one cloud only, FLOCI_MCP_READ_ONLY=true only the tools
that change nothing. Docs: https://github.com/floci-io/floci-ui#mcp-server-for-ai-agents
`;

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(USAGE);
  process.exit(0);
}
const http = args.includes("--http");

if (!http) {
  // stdout carries the protocol, so every log line goes to stderr.
  console.log = console.error;
  console.info = console.error;
  console.warn = console.error;
  console.debug = console.error;
}

dotenv.config({ quiet: true });
await loadEmulatorManifest();

if (http) {
  const portFlag = args.indexOf("--port");
  const port = Number(portFlag >= 0 ? args[portFlag + 1] : (process.env.PORT ?? 4502));
  const trustedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const route = (request: Request): Response | Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (pathname !== "/mcp") return new Response("Not Found", { status: 404 });
    if (!mcpOriginAllowed(request, trustedOrigins)) return new Response("Forbidden", { status: 403 });
    return handleMcpRequest(request, { version: VERSION });
  };
  if (typeof Bun !== "undefined") {
    Bun.serve({
      port,
      fetch(request, server) {
        server.timeout(request, MCP_REQUEST_TIMEOUT_SECONDS);
        return route(request);
      },
    });
  } else {
    // Under Node (the npm package) no idle timeout cuts a long request short:
    // Node's own request timeout is 300 seconds.
    const { serve } = await import("@hono/node-server");
    serve({ port, fetch: route });
  }
  console.error(`floci-mcp listening on http://localhost:${port}/mcp`);
} else {
  await createMcpServer({ version: VERSION }).connect(new StdioServerTransport());
}
