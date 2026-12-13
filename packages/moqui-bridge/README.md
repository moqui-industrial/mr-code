# `@moqui/bridge`

Isolated MR Moqui bridge for the `moqui/mr-code` minimal fork of T3 Code.

- `selfhost.ts`: Reads `~/.config/mr-code/selfhost.json` and resolves the fastest healthy route (`lan` → `tailscale` → `edge`).
- `forge.ts`: Client for `moqui-egress` per-repo chunked `GitHub ↔ Smithy` migration (`github` ⇄ `dual_github_primary` ⇄ `dual_smithy_primary` ⇄ `smithy`).
- `cluster.ts`: Client for `mr-moqui` control plane (`/readyz`, `/.well-known/moqui/agent-code`, `/v1/cluster/status`) and `D100` non-privileged GPU pod request builder.
