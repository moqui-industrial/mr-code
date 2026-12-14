# MR Code

Build the [Linux and Android clients](packaging/mr-code/README.md) with `packaging/mr-code/build-release.sh`.
They use the existing MR Moqui Agent Code Workbench, command handlers and entities.
The release does not start an embedded application server or maintain a second thread database.

## Upstream workspace

The repository keeps the upstream workspace for compatibility and development.
Its standard build commands below produce the legacy application with its own persistence.
They do not build the MR Moqui client release.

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

## Syncing Upstream T3 Code

```bash
git fetch upstream
git merge upstream/main
```
