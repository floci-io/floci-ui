# @floci/mcp

An [MCP](https://modelcontextprotocol.io) server for [Floci](https://floci.io), the free local emulators
for AWS, Azure, GCP and OCI. One set of twelve tools reaches every service the
[Floci console](https://github.com/floci-io/floci-ui) shows: list, create, inspect and delete resources,
and run each service's own actions (invoke a function, send and receive messages, upload and download
objects, query a table, encrypt with a key, start an instance, ...).

## Use it

Start the emulators you need (`floci aws start`, or `docker compose up`), then register the server with
your agent. It needs Node 20 or later; Node 26 requires 26.15.1 or later.

If you use an earlier Node 26 release, upgrade and restart existing MCP processes before using the
server. See the [CVE-2026-143945 advisory](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability).

Claude Code:

    claude mcp add floci -- npx -y @floci/mcp

Cursor, Claude Desktop, Windsurf, Kiro:

```json
{
  "mcpServers": {
    "floci": { "command": "npx", "args": ["-y", "@floci/mcp"] }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.floci]
command = "npx"
args = ["-y", "@floci/mcp"]
```

Ask the agent to call `floci_status` to see which emulators it reaches.

No Node? The same server runs from Docker:
`docker run -i --rm --add-host=host.docker.internal:host-gateway floci/floci-mcp`.

## Configuration

The emulators are expected on `localhost` at their usual ports: 4566 (AWS), 4577 (Azure), 4588 (GCP),
4599 (OCI).

| Variable | Use |
|---|---|
| `FLOCI_ENDPOINT`, `FLOCI_AZURE_ENDPOINT`, `FLOCI_GCP_ENDPOINT`, `FLOCI_OCI_ENDPOINT` | An emulator on another host or port |
| `FLOCI_EMULATOR_HOST` | The host all four default endpoints name (default `localhost`) |
| `FLOCI_CLOUD` | Offer one cloud only: `aws`, `az`, `gcp` or `oci` |
| `FLOCI_MCP_READ_ONLY` | `true` offers only the tools that change nothing |

`floci-mcp --http [--port N]` serves Streamable HTTP on `/mcp` (default port 4502) instead of stdio.

Full documentation: https://github.com/floci-io/floci-ui/blob/main/docs/mcp.md
