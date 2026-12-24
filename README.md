<p align="center">
  <img src="docs/images/floci-black.svg#gh-light-mode-only" alt="Floci UI" width="460" />
  <img src="docs/images/floci-white.svg#gh-dark-mode-only" alt="Floci UI" width="460" />
</p>

<p align="center">
  <strong>Any Cloud. Locally.</strong><br />
  Web console and MCP server for the Floci emulators: browse and manage AWS, Azure, GCP and OCI resources on your machine, by hand or from an AI agent.
</p>

<p align="center">
  <a href="https://github.com/floci-io/floci-ui/releases/latest"><img src="https://img.shields.io/github/v/release/floci-io/floci-ui?label=latest%20release&color=blue" alt="Latest Release"></a>
  <a href="https://github.com/floci-io/floci-ui/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/floci-io/floci-ui/ci.yml?branch=main&label=ci" alt="CI Status"></a>
  <a href="https://hub.docker.com/r/floci/floci-ui"><img src="https://img.shields.io/docker/pulls/floci/floci-ui?label=docker%20pulls" alt="Docker Pulls"></a>
  <a href="https://hub.docker.com/r/floci/floci-ui"><img src="https://img.shields.io/docker/image-size/floci/floci-ui/latest?label=image%20size" alt="Docker Image Size"></a>
  <a href="https://www.npmjs.com/package/@floci/mcp"><img src="https://img.shields.io/npm/v/@floci/mcp?label=%40floci%2Fmcp" alt="npm @floci/mcp"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#mcp-server-for-ai-agents">MCP</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="#community">Community</a>
</p>

<p align="center">
  <img src="docs/images/floci-ui-console.png" alt="Floci UI console" width="900" />
</p>

---

## What is Floci UI?

Floci UI is two things built on one set of cloud adapters:

- **A web console** for the [Floci](https://github.com/floci-io/floci) local emulators.
- **An MCP server**, `floci-mcp`, that gives AI agents the same reach through one set of tools.

Neither emulates anything: the API turns each request into real cloud-SDK calls against the runtimes you already run, and shows only what they return. No demo rows, no mock metrics, real empty states.

| Emulator | Cloud | Port |
|---|---|:-:|
| [floci](https://github.com/floci-io/floci) | AWS | 4566 |
| [floci-az](https://github.com/floci-io/floci-az) | Azure | 4577 |
| [floci-gcp](https://github.com/floci-io/floci-gcp) | GCP | 4588 |
| [floci-oci](https://github.com/floci-io/floci-oci) | OCI | 4599 |

## Quick Start

```bash
docker compose up                              # AWS only
docker compose --profile multicloud up         # AWS + Azure + GCP + OCI
```

Open **http://localhost:4500**.

<details>
<summary>Other ways to run it</summary>

**From Floci itself.** Floci starts the console on demand at `http://localhost:4566/_floci/ui` (needs the Docker socket mounted; see the [Floci docs](https://floci.io/floci/ui/)).

**Podman.** `floci` mounts the host container socket to start Lambda and Postgres containers.  By default, `docker-compose.yml` maps the host `Docker socket` to `/var/run/docker.sock` inside the container, which Podman can't use.

Before starting the stack, point the mount at the `Podman's socket` using `environment shell` variables or setting `variables` inside `.env` file:
```bash
# For usage examples look inside `.env.example` file

# Manually set environment shell variables
export PODMAN_SOCK=${XDG_RUNTIME_DIR:-/var/run}/podman/podman.sock
export FLOCI_CONTAINER_SOCKET=${PODMAN_SOCK}

# Redirect environment variables to .env file
cat <<'EOF' >> .env
PODMAN_SOCK=${XDG_RUNTIME_DIR:-/var/run}/podman/podman.sock
FLOCI_CONTAINER_SOCKET=${PODMAN_SOCK}
EOF
```

Without it, `podman-compose up` aborts with `statfs /var/run/docker.sock: no such file or directory` and the service doesn't start.

**Rootless podman**
If you need to run the stack using `rootless Podman`, then check that you have configured `Podman` for the `user scope`:
```bash
# Execute as non-root user
systemctl --user enable --now podman.socket

systemctl --user status podman.socket
```

The output of the last command should show as follows:
```bash
● podman.socket - Podman API Socket
    Loaded: loaded (/usr/lib/systemd/user/podman.socket; enabled; preset: enabled)
    Active: active (listening) # Needs to be `active listening`
```

**"Address already in use" error**
Because of `Podman daemonless architecture` you are able to run the stack using `podman-compose up` when `podman.socket` is inactive. In that case `Podman` creates an empty host directory at the socket path, making `podman.socket` service to fail on start with an error `Address already in use. Failed to listen on podman.socket - Podman API Socket.`.

Check if a file at the `socket path` is an actual `socket` or a `directory`:
```bash
# If running Podman as user
ls -ld "${XDG_RUNTIME_DIR}/podman/podman.sock"
srw-rw---- 1 user user 0 Dec  5 01:51 /run/user/1000/podman/podman.sock

# If running Podman as root
sudo ls -ld /run/podman/podman.sock
srw-rw---- 1 root root 0 Oct  3 20:21 /run/podman/podman.sock
```

The `output` has to start with the `"s"` permission bit, confirming that it is in fact a `socket file`.

On the other hand, if the `output` starts with the `"d"` bit, then it is a directory, and you will get an error when starting `podman.socket` service. **To fix this** you should **stop the stack**, **remove the stale directory** and **restart the service**:
```bash
# Stop the stack
podman-compose stop

# Confirm it is a directory
ls -ld "${XDG_RUNTIME_DIR}/podman/podman.sock" # or "/run/podman/podman.sock" if running Podman as root
drwxr-xr-x 2 user user 40 Dec  5 02:33 /run/user/1000/podman/podman.sock # output shows "d" at the start, confirming that is a directory

# Remove the stale directory
rm -r "${XDG_RUNTIME_DIR}/podman/podman.sock" # or "/run/podman/podman.sock" if running Podman as root

# Restart `podman.socket` service
systemctl --user restart podman.socket # or without "--user" if running Podman as root
```

**Single image**, UI and API on one port:

```bash
docker run -p 4500:4500 -e FLOCI_ENDPOINT=http://host.docker.internal:4566 floci/floci-ui
```

</details>

## MCP server for AI agents

Start the emulators you need (`floci aws start`, or `docker compose up`), then register the server with your agent. With Claude Code:

| You have | Run |
|---|---|
| The Floci agent plugin | `/plugin marketplace add floci-io/floci-cli`, then `/plugin install floci@floci`: the server comes with it |
| Docker or Podman | `claude mcp add floci -- docker run -i --rm --add-host=host.docker.internal:host-gateway floci/floci-mcp` |
| Node 20 or later (Node 26 requires 26.15.1+) | `claude mcp add floci -- npx -y @floci/mcp` |
| The console running | `claude mcp add --transport http floci http://localhost:4500/api/mcp` |

Ask the agent to call `floci_status` to check it. Cursor, Claude Desktop, Codex, Windsurf and Kiro configuration, the twelve tools and the variables are in the [MCP guide](docs/mcp.md).

## Features

- **One console, four clouds.** Switch clouds from the header or Settings; the nav is built from what each runtime supports.
- **Visible AWS region.** Switch the region in the header; an accented border marks a saved override of the console default. See [console navigation](docs/navigation.md).
- **Generic Cloud Explorer.** List, search, create, inspect (Plain Text, JSON and Table views) and delete, with multi-select and bulk delete. Every service renders from a schema.
- **Tools for AI agents.** The same adapters as an [MCP server](#mcp-server-for-ai-agents), one Docker or `npx` command away.
- **Honest availability.** Available services stay visible even when they have no resources. Expand Unavailable to see disabled services and their reasons. See [supported services](docs/services.md).
- **Rich workspaces where a flat form is not enough:** object browser, DynamoDB and SQL query editors, EC2 and VPC tools, Lambda invoke with logs, Logs Insights, SES mailbox and more. See [features](docs/features.md).

### AWS RDS Database Insights

Select a PostgreSQL or Aurora PostgreSQL instance in AWS RDS, then open **Database Insights**
in the resource inspector. Choose a time range to see monitoring status, database load, top SQL,
and wait events. Select a statement or wait event to filter the load chart. On a Floci runtime
with advanced diagnostics, inspect lock trees and execution plans for that selection or create
an analysis report for the time range.

## Documentation

| | |
|---|---|
| [Supported services](docs/services.md) | What each cloud offers, verification notes, known runtime gaps |
| [MCP server](docs/mcp.md) | Clients, tools, variables, HTTP mode |
| [Configuration](docs/configuration.md) | API variables, emulator sidecar, reverse proxies |
| [Troubleshooting](docs/troubleshooting.md) | Connection, availability, auth and S3 problems |
| [Architecture](docs/architecture.md) | Request path and adapter registry |

## Contributing

Requires Node 22.22+ or 24.15+, pnpm 9+, Bun, and a running Floci (`docker compose up floci` is enough).

```bash
pnpm install
cp .env.example packages/api/.env
pnpm dev                                              # UI :4500 + API :4501
pnpm lint && pnpm type-check && pnpm test && pnpm build   # before opening a PR
```

Frontend e2e tests use mocked `/api/*` and need no emulator: `pnpm --filter @floci/frontend test:e2e`.

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Prefer the Cloud Explorer and generic SPI over new pages, keep placeholders explicit, and update the docs when the visible surface changes.

## Community

Join the Floci community on [Slack](https://floci.io/slack) or [GitHub Discussions](https://github.com/orgs/floci-io/discussions). Questions, feature ideas and early proposals are welcome there; ideas for how the console looks or is organised start in this repo's [Ideas](https://github.com/floci-io/floci-ui/discussions/categories/ideas) discussions (see [CONTRIBUTING.md](CONTRIBUTING.md#ui-and-design-changes)).

Projects the community has built around Floci:

- [floci-dash](https://github.com/ofsazib/floci-dash) is a community AWS dashboard on Cloudscape with an EC2 web terminal (AWS only).
- [Floci Studio](https://github.com/pmaojo/floci-studio) is an unofficial community console for Floci with a marketplace of local Docker recipes (AWS only).
- [floci-mcp-unofficial](https://github.com/pmaojo/floci-mcp-unofficial) is an unofficial MCP server that lets AI agents inspect and provision a local Floci runtime (AWS, Azure, GCP and OCI).

Built something for Floci? Open a PR to list it.

## Star History

<p align="center">
  <a href="https://www.star-history.com/?repos=floci-io%2Ffloci-ui&type=date&legend=top-left">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=floci-io/floci-ui&type=date&theme=dark&legend=top-left" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=floci-io/floci-ui&type=date&legend=top-left" />
      <img width="600" alt="Star History Chart" src="https://api.star-history.com/chart?repos=floci-io/floci-ui&type=date&legend=top-left" />
    </picture>
  </a>
</p>

## Contributors

<a href="https://github.com/floci-io/floci-ui/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=floci-io/floci-ui&max=100&columns=20" alt="Floci UI contributors" />
</a>

## License

[MIT](LICENSE), part of the [Floci](https://floci.io) ecosystem.
