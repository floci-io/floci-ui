# MCP server for AI agents

The adapters behind the console are also an [MCP](https://modelcontextprotocol.io) server,
`floci-mcp`, so an agent (Claude Code, Cursor, Codex, Claude Desktop, Kiro, ...) can work with all four
emulators through one set of tools. Start the emulators you need first (`floci aws start`, or
`docker compose up`); the server finds them on their usual ports.

**With the Floci agent plugin** (Claude Code), the server comes with the plugin, nothing else to set up:

    /plugin marketplace add floci-io/floci-cli
    /plugin install floci@floci

**With Docker**, which every Floci setup already has:

    claude mcp add floci -- docker run -i --rm --add-host=host.docker.internal:host-gateway floci/floci-mcp

With Podman, the same command with `podman run`.

**With Node 20 or later:**

    claude mcp add floci -- npx -y @floci/mcp

If you use Node 26, use 26.15.1 or later and restart existing MCP processes after upgrading.
Earlier Node 26 releases are affected by [CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability).
Node 22 and 24 are not affected by this issue. The Docker image runs the Bun-compiled server.

**With the console already running**, it serves the same tools over HTTP, with nothing to install:

    claude mcp add --transport http floci http://localhost:4500/api/mcp

What an agent changes this way is recorded in the console's activity feed, with `AI agent (MCP)` as its
source and `/api/mcp` as its path, so a search for `mcp` on the Activity page finds it. Reads are not
recorded, as for the console itself. The standalone `floci-mcp` keeps no feed.

Other clients take the same command in their MCP configuration. Cursor (`.cursor/mcp.json`), Claude
Desktop (`claude_desktop_config.json`), Windsurf and Kiro use this shape (or `"command": "npx"`,
`"args": ["-y", "@floci/mcp"]`):

```json
{
  "mcpServers": {
    "floci": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "--add-host=host.docker.internal:host-gateway", "floci/floci-mcp"]
    }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.floci]
command = "docker"
args = ["run", "-i", "--rm", "--add-host=host.docker.internal:host-gateway", "floci/floci-mcp"]
```

To check it, ask the agent to call `floci_status`: it lists each cloud, its endpoint and whether the
emulator answers.

There are twelve tools, driven by each service's schema, so every service in the console is reachable with
no per-service tool:

| Tool | Does |
|---|---|
| `floci_status` | Which emulators are offered and whether each answers |
| `connection_info` | How code, tests and CLIs reach one emulator: endpoint, account, region or project, and the variables `floci <cloud> env` exports |
| `list_services` | The services of one cloud |
| `describe_service` | A service's create fields, filters, update fields and the `run_action` names it offers now |
| `list_resources`, `get_resource` | Read resources |
| `find_resources` | Search every available service of one cloud for a resource by name or id, at most six services at a time and ten seconds each |
| `create_resource`, `update_resource`, `delete_resource`, `update_tags` | Change resources |
| `run_action` | A service's own actions: `invoke`, `sendMessage`, `receiveMessages`, `object.upload`, `object.download`, `item.query`, `encrypt`, `start`, ... Also what the console has panels for: `queryLogs` (Logs Insights), `listTriggers`, `createTrigger` and `deleteTrigger` on a function, and `listSqlDatabases`, `listSqlTables` and `querySql` where the console has a SQL explorer. `querySql` runs the statement as given, so a read-only server does not offer it |

The server reads the [configuration](configuration.md) variables. The ones that matter most here:

| Variable | Use |
|---|---|
| `FLOCI_ENDPOINT`, `FLOCI_AZURE_ENDPOINT`, `FLOCI_GCP_ENDPOINT`, `FLOCI_OCI_ENDPOINT` | An emulator on another port, for example a second instance: `docker run -i --rm --add-host=host.docker.internal:host-gateway -e FLOCI_ENDPOINT=http://host.docker.internal:4567 floci/floci-mcp` |
| `FLOCI_EMULATOR_HOST` | The host all four default endpoints name: `localhost`, and `host.docker.internal` in the image |
| `FLOCI_CLOUD` | Offer one cloud only (`aws`, `az`, `gcp` or `oci`) |
| `FLOCI_MCP_READ_ONLY` | `true` offers only the tools and actions that change nothing |
| `FLOCI_CLIENT_HOST` | The host `connection_info` tells clients to use when the server reaches the emulators by another name, such as `localhost` when the endpoints name Docker Compose services. `host.docker.internal` is reported as `localhost` without it |
| `FLOCI_MCP` | `false` turns off the console's `/api/mcp` route |

`floci-mcp --http [--port N]` serves Streamable HTTP on `/mcp` instead of stdio (`PORT`, default
`4502`). The HTTP routes refuse browser requests from origins outside `CORS_ALLOWED_ORIGINS`. On Linux,
`--add-host=host.docker.internal:host-gateway` is what lets the container reach the emulators on the
host; Docker Desktop and Podman have the name already. From a checkout, `bun run packages/api/src/mcp.ts` runs the
server from source.

## Releases

Each Floci UI release publishes the server as the `floci/floci-mcp` image on Docker Hub (amd64 and arm64) and as
[`@floci/mcp`](https://www.npmjs.com/package/@floci/mcp) on npm, at the same version as the console.
