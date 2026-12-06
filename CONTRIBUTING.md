# Contributing to Floci UI

Thank you for your interest in contributing! Floci UI is the web console / DevTools
for the [Floci](https://floci.io) local cloud emulator. It is a community-driven
project and all contributions are welcome.

## Ways to Contribute

- **Bug reports**: open an issue with a minimal reproduction (steps, expected vs. actual)
- **Feature requests**: open an issue describing the console feature or service page you need
- **Pull requests**: bug fixes, new service UI, or UX improvements (layout and look-and-feel
  changes start as a Discussion first, see [UI and Design Changes](#ui-and-design-changes))
- **Design ideas**: open a Discussion in [Ideas](https://github.com/floci-io/floci-ui/discussions/categories/ideas) to propose a change to how the console looks or is organised
- **Service coverage**: wire a new Floci-backed service into the console

## Project Layout

This is a pnpm workspace monorepo with two packages:

| Package | Stack | Responsibility |
|---|---|---|
| `packages/frontend` | React + Vite + TypeScript | The console UI served on port `4500` |
| `packages/api` | Bun + Hono + AWS SDK v3 | Backend on port `4501` that translates the UI's REST/JSON requests into AWS SDK calls against Floci core |

The frontend talks only to `/api/*` (proxied to `packages/api`); the API talks to the
Floci emulators. Never have the frontend reach a cloud endpoint directly.

## Getting Started

### Prerequisites

- Node.js 22.22.2+ or 24.15+ (CI uses 24)
- pnpm 9+
- [Bun](https://bun.sh/) (required by `packages/api`)
- Docker (optional, only for running the full stack via `docker compose`)

### Install

```bash
git clone https://github.com/floci-io/floci-ui.git
cd floci-ui
pnpm install
```

### Run

The UI needs three components running: Floci core (`:4566`), the API (`:4501`), and the
frontend (`:4500`).

**Option A, Docker Compose (recommended):**

```bash
docker compose up                        # AWS-only
docker compose --profile multicloud up   # adds Azure + GCP + OCI emulators
```

**Option B, local dev (three terminals):**

```bash
# 1. Floci core (see README for the docker run / local-clone options)
# 2. API backend
pnpm dev:api
# 3. Frontend
pnpm dev
```

Open the UI at http://127.0.0.1:4500/. See [README.md](README.md) for full setup,
environment variables, and troubleshooting.

### Checks

Run these before opening a PR:

```bash
pnpm lint          # eslint (frontend)
pnpm type-check    # tsc on both packages
pnpm test          # bun test (api) + vitest (frontend)
pnpm build         # production build
```

## Branching Model

Floci UI releases with release-please. Docker images are never published on an ordinary PR
merge, only when a maintainer merges the release PR, which tags the release.

| Branch / ref | Purpose | Docker published? |
|---|---|---|
| `main` | Integration branch: all PRs merge here. Treated as unstable. | No |
| `X.Y.Z` tag | Created by merging the release PR. The multi-arch Docker publish runs from it. | Yes (`floci/floci-ui:x.y.z`, `floci/floci-ui:latest`) |

## Commit Message Format

This project uses [Conventional Commits](https://www.conventionalcommits.org/).

> **The PR title must follow this format**, since it becomes the squash-merge commit message.
> CI checks the title and every commit on the branch.

### Format

```
<type>[optional scope]: <description>
```

- **type**: one of the values in the table below (lowercase)
- **scope**: optional, in parentheses, identifies the package or service area
  (e.g. `frontend`, `api`, `s3`, `ec2`, `serverless`, `docker`, `ci`)
- **description**: short summary in the imperative mood, no trailing period
- Append `!` before the colon to signal a breaking change: `feat(api)!:`

| Type | When to use | Version bump |
|------|-------------|--------------|
| `feat` | New console feature, service page, or API route | minor |
| `fix` | Bug fix or compatibility correction | patch |
| `perf` | Performance improvement | patch |
| `revert` | Reverts a previous commit | patch |
| `docs` | Documentation only | none |
| `style` | Formatting, whitespace, no logic change | none |
| `chore` | Build, CI, dependencies, housekeeping | none |
| `refactor` | Code restructure without behavior change | none |
| `test` | Adding or updating tests | none |
| `build` | Build system or tooling changes | none |
| `ci` | CI workflow changes | none |
| `BREAKING CHANGE` | Footer or `!` suffix, incompatible change | major |

### Valid examples ✅

```
feat(s3): add object preview panel to the bucket explorer
fix(api): handle missing region in EC2 status call
perf(frontend): memoize the service catalog query
chore: bump vite to 5.4
docs: update README with multicloud compose profile
refactor(serverless): extract lambda env-var mapping
test(api): cover the clouds/aws/status route
feat(api)!: change resource list response shape
ci: add multi-arch release workflow
```

### Invalid examples ❌

```
Add object preview                   # missing type
Feature: add something               # "Feature" is not a valid type
feat : space before colon            # space before colon
feat(s3)add missing colon            # missing colon
FIX(api): uppercase type             # type must be lowercase
feat(my scope): scope has spaces     # scope cannot contain spaces
wip: still working on this           # "wip" is not a recognised type
```

Do not include `Co-Authored-By` trailers for AI tools in commit messages. Attribution
should be limited to human contributors. The same applies to the PR title and description,
which become the squash-merge commit message.

The PR Hygiene check enforces this without matching names, since many AI product names
are also people's names. It rejects a co-author whose address belongs to a GitHub bot
account, a `noreply@` address outside GitHub's own privacy domain, or an exact address a
known agent tool writes (such as `cursoragent@cursor.com`). A trailer it cannot recognise
still passes the check, but it is still against the rule above.

### Signed commits

Every commit in a PR must be GPG or SSH signed and show as **Verified** on GitHub. See
[managing commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification)
to set it up, then re-sign the commits your PR adds and force-push:

```
git rebase --exec 'git commit --amend --no-edit -S' origin/main
git push --force-with-lease
```

## Architecture & Agent Instructions

See [AGENTS.md](AGENTS.md) for a detailed description of the architecture (frontend →
`/api/*` → Cloud Proxy → adapters), the schema-driven multi-cloud model, and the canonical
pattern for adding a new service to the Cloud Explorer.

`AGENTS.md` is the canonical agent-instructions file for this repository, following the
[AGENTS.md standard](https://agents.md/). The agent-specific filenames are symlinks to it,
so there is a single source of truth. If your coding agent expects a different filename,
create a local symlink to `AGENTS.md` instead of copying the file:

```bash
ln -s AGENTS.md CLAUDE.md
ln -s AGENTS.md GEMINI.md
ln -s ../AGENTS.md .github/copilot-instructions.md
```

## Adding a New Service UI

When wiring a new service into the console, follow these rules:

- Use existing Floci AWS-compatible endpoints. Do not add custom backend endpoints
  just for the UI unless the core project explicitly accepts that contract.
- In `packages/api`, add a route that calls the appropriate AWS SDK v3 client against
  Floci core. Never invent a custom protocol.
- In `packages/frontend`, add the service page and register it in the navigation.
- Prefer real empty states over sample data; show placeholders when a service is not
  wired yet. No decorative data or fake operational metrics.
- Keep service status notes in `docs/services.md` accurate.
- Add verification notes for any newly wired operations.

## UI and Design Changes

The console's layout and look and feel are a product decision, so changes to them follow
**Discussion, then issue, then PR**:

1. **Discussion.** Open a Discussion in the [Ideas category](https://github.com/floci-io/floci-ui/discussions/categories/ideas)
   describing the idea, with a mockup or screenshots and the problem it solves.
2. **Issue.** Once a maintainer accepts the idea in the Discussion, an issue is opened from it.
3. **PR.** Implement it in a PR that closes that issue (`Closes #N`).

This applies to changes such as:

- the app shell: header, sidebar, navigation grouping or order, header controls
- moving a control or a piece of information to a different place, or adding a new global
  page or settings surface
- theme, colours, typography, spacing, icons, or density
- restyling a shared component (tables, forms, the inspector, Console Home cards) in a way
  that changes how every service looks
- new descriptive copy shown across services

It does **not** apply to a new service rendered through the existing Cloud Explorer views,
a bug fix that restores the intended layout or behaviour, or an accessibility fix. Those can
go straight to a PR.

A layout or look-and-feel PR without an accepted Discussion will be asked to start one
before it can be reviewed further. Your work is not wasted: the screenshots from the PR are
a great starting point for the Discussion.

## Pull Request Guidelines

1. Branch off `main`: `git checkout -b feat/my-feature`
2. Open a PR targeting `main`.
3. Make sure `pnpm lint`, `pnpm type-check`, `pnpm test`, and `pnpm build` all pass before requesting review.
4. Keep PRs focused: one feature or fix per PR.
5. Reference any related issues in the PR description, and keep the template's
   `## Summary`, `## Type of change` and `## Checklist` sections.
6. For layout or look-and-feel changes, close an issue that came from an accepted Discussion
   (see [UI and Design Changes](#ui-and-design-changes)).

Docker images are never built on contributor PRs, so merging to `main` is always cheap.

### Pull Request Limits and Review Bandwidth

To make sure every contribution gets a thorough, high-quality review in a reasonable time, we ask contributors to keep **no more than 4 open pull requests**, drafts included, at any time in this repository, and **no more than 2 of them ready for review**.

- **Why this policy exists:** maintainer review time is limited. Capping concurrent open PRs prevents review backlogs, reduces context switching, and keeps PR cycle times short for everyone.
- **Dependent work:** if your work depends on a PR that has not been merged yet, build on that branch or note the dependency in the discussion instead of opening separate, uncoordinated PRs.
- **Draft PRs:** drafts do not count against the limit of 2 ready pull requests, but they do count toward the total of 4. You can have, for example, 2 ready and 2 drafts, or 1 ready and 3 drafts. Use drafts for work in progress, not as a queue of finished changes waiting for a review slot, and mark a draft as ready for review only when you have review capacity available.
- **How it is applied:** a bot turns a pull request back into a draft if it would be your 3rd ready for review, and closes a pull request opened while you already have 4 open, drafts included. Your branch and commits are always kept: mark the draft ready again once one of your ready pull requests is merged, closed or turned into a draft, and reopen a closed pull request once you have fewer than 4 open. Maintainers and dependency bots are not counted.

Once your current pull requests are reviewed, merged, or closed, you are welcome to open new ones!

## Release Process (maintainers)

Releases are cut when there is something worth shipping. Unlike the emulators, floci-ui is
not on a fixed train.

Releases are made with [release-please](https://github.com/googleapis/release-please)
(`.github/workflows/release-please.yml`). On every push to `main` it keeps one release PR
open, titled `chore(main): release X.Y.Z`, which bumps the version in `package.json` and
`packages/frontend/package.json` and adds the `CHANGELOG.md` entry for the Conventional
Commits since the last release. To release, review that PR (the version and notes can be
edited there) and merge it.

Merging the release PR tags the release (plain `X.Y.Z`, no `v`) and creates the GitHub
Release. The same workflow then runs `.github/workflows/release.yml` against the tag, which
builds the frontend bundle and the API binary, then packages and pushes a multi-arch
(`linux/amd64,linux/arm64`) image as `floci/floci-ui:x.y.z` and `floci/floci-ui:latest`.
CodeQL and Trivy then scan the tag.

If a publish step fails, re-run it without cutting a new version: Actions -> Release Please
-> Run workflow, with `tag` set to the existing tag (e.g. `0.8.0`).

Publishing requires the `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` repository secrets, and
release-please requires `GH_TOKEN` to be a fine-grained PAT with contents and pull-requests
write. The default `GITHUB_TOKEN` cannot be used: PRs opened with it do not run CI.

`CHANGELOG.md` is generated. Do not edit it by hand; a genuine correction goes in a PR
carrying the `changelog-edit` label.

Nothing is published on any other PR merge: only merging the release PR produces artifacts.

## Testing Policy for Pull Requests

As a project policy:

- Pull requests that introduce new behavior should include tests that validate it
  (`bun test` in `packages/api`), or a clear note on why they can't be tested in isolation.
- Pull requests that fix bugs should include a regression test whenever realistic.
- Documentation, formatting, dependency housekeeping, or low-risk refactors may not
  require new tests, but `pnpm lint`, `pnpm type-check`, and the existing suite must
  still pass.

All checks (`pnpm lint`, `pnpm type-check`, `pnpm test`, `pnpm build`) must pass before merge.

## Reporting Security Issues

Please do **not** open public issues for security vulnerabilities. Report them privately
using [GitHub private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing/privately-reporting-a-security-vulnerability).
