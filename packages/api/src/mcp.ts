import dotenv from "dotenv";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { handleMcpRequest, MCP_REQUEST_TIMEOUT_SECONDS, mcpOriginAllowed } from "./mcp/http";
import { createMcpServer } from "./mcp/server";
import { loadEmulatorManifest } from "./service/emulatorManifest";

/**
 * floci-mcp: the Floci console's cloud adapters as an MCP server, without the console.
 *
 *   floci-mcp                  stdio, for an agent that starts it
 *   floci-mcp --http [--port]  Streamable HTTP on /mcp (PORT, default 4502)
 *
 * Emulator endpoints follow the console's variables (FLOCI_ENDPOINT, FLOCI_AZURE_ENDPOINT,
 * FLOCI_GCP_ENDPOINT, FLOCI_OCI_ENDPOINT, FLOCI_CLOUD), defaulting to each emulator's local port.
 */
const args = process.argv.slice(2);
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
  Bun.serve({
    port,
    fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname !== "/mcp") return new Response("Not Found", { status: 404 });
      if (!mcpOriginAllowed(request, trustedOrigins)) return new Response("Forbidden", { status: 403 });
      server.timeout(request, MCP_REQUEST_TIMEOUT_SECONDS);
      return handleMcpRequest(request);
    },
  });
  console.error(`floci-mcp listening on http://localhost:${port}/mcp`);
} else {
  await createMcpServer().connect(new StdioServerTransport());
}
