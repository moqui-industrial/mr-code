# MR Code (`moqui/mr-code`)

Minimal soft fork of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) wired cleanly to **MR Moqui** (`moqui/mr-moqui`).

## Design Rule: Minimal Fork

- Upstream T3 Code UI (`apps/web`, `apps/desktop`, `apps/mobile`) stays untouched so MR Code behaves identically to T3 Code and `git fetch upstream && git merge upstream/main` stays clean.
- Side-by-side install identifiers (`org.moqui.mrcode` / `mrcode`) are enabled via environment variables (`MR_CODE_APP_ID`, `MR_CODE_APP_NAME`, `MR_CODE_SCHEME`), so MR Code installs beside stock T3 Code without colliding on app IDs, config directories, or ports.
- All MR Moqui integrations live in [`packages/moqui-bridge/`](packages/moqui-bridge/README.md):
  - **Chunked GitHub ↔ Smithy forge routing** via `moqui-egress` (`/v1/forge/*`, `/v1/cli`)
  - **Cluster & `D100` GPU workload bridge** via `mr-moqui` (`/readyz`, `/.well-known/moqui/agent-code`, `/v1/cluster/status`)
  - **Self-hosted homelab route resolver** (`~/.config/mr-code/selfhost.json`: LAN → Tailscale → edge failover)

## Quick Build Commands

```bash
# Side-by-side Desktop build (Linux AppImage / macOS DMG / Windows NSIS)
MR_CODE_APP_ID=org.moqui.mrcode pnpm run build:desktop
MR_CODE_APP_ID=org.moqui.mrcode pnpm run dist:desktop:linux

# Side-by-side Mobile config & Android build
MR_CODE_APP_ID=org.moqui.mrcode MR_CODE_APP_NAME="MR Code" MR_CODE_SCHEME=mrcode \
  pnpm --filter @t3tools/mobile run config:prod

# Run @moqui/bridge unit + live kind-moqui-lab integration tests
pnpm --filter @moqui/bridge test
```

## Smithy Source Control Provider

[`packages/source-control-smithy/`](packages/source-control-smithy/) is a native source control provider for Smithy, the git hosting of MR Moqui. The Pulls tab, the PR tools, and CI checks, logs and re-runs use the Smithy REST at `/rest/s1/moqui/git/{repositoryId}/...`. No GitHub is used.

Configure the server:

| Variable or file                   | Use                                                                                                                                           |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `MR_CODE_SMITHY_HOSTS`             | Comma-separated `[scheme://]host[:port][/pages]`, for example `mr.example.com/code`. `/pages` is the path the merge request pages live below. |
| `MR_CODE_SMITHY_TOKEN`             | A Smithy access token (key scope `git`). It goes only to the hosts in `MR_CODE_SMITHY_HOSTS`.                                                 |
| `~/.config/mr-code/smithy.json`    | Per-host tokens: `{"hosts": {"mr.example.com": {"token": "..."}}}`.                                                                           |
| Settings → Source control → Smithy | One access token. It comes before the variable and the file, for named hosts only.                                                            |
| `MR_CODE_SMITHY_DETECT=off`        | Stops the detection of HTTPS remotes at `/git/<group>/<repo>.git` on hosts that are not named.                                                |

Upstream touch: one import and one list entry in `packages/source-control-definitions/src/registry.ts`, one line in `apps/server/src/sourceControl/builtInDrivers.ts`, and the workspace dependencies.

## Syncing Upstream T3 Code

```bash
git fetch upstream
git merge upstream/main
```
