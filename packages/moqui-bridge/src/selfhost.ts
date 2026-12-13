import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export type RouteKind = "lan" | "tailscale" | "edge";

export interface SelfHostConfig {
  appId: string;
  controlPlaneUrl: string;
  egressUrl: string;
  mrCodeServerUrl: string;
  edgeFallbackUrl?: string;
  routes: RouteKind[];
}

export interface RouteProbeResult {
  route: RouteKind;
  url: string;
  ok: boolean;
  latencyMs: number;
}

export const DEFAULT_SELFHOST_PATH = NodePath.join(
  NodeOS.homedir(),
  ".config",
  "mr-code",
  "selfhost.json",
);

export async function loadSelfHostConfig(
  filePath = DEFAULT_SELFHOST_PATH,
): Promise<SelfHostConfig> {
  const raw = await NodeFSP.readFile(filePath, "utf8");
  const parsed = JSON.parse(raw) as Partial<SelfHostConfig>;
  if (!parsed.controlPlaneUrl || !parsed.egressUrl || !parsed.mrCodeServerUrl) {
    throw new Error(`Invalid selfhost config at ${filePath}: missing required URLs`);
  }
  return {
    appId: parsed.appId ?? "org.moqui.mrcode",
    controlPlaneUrl: parsed.controlPlaneUrl.replace(/\/+$/, ""),
    egressUrl: parsed.egressUrl.replace(/\/+$/, ""),
    mrCodeServerUrl: parsed.mrCodeServerUrl.replace(/\/+$/, ""),
    edgeFallbackUrl: parsed.edgeFallbackUrl?.replace(/\/+$/, ""),
    routes: parsed.routes?.length ? parsed.routes : ["lan", "tailscale", "edge"],
  };
}

/**
 * Probes candidate endpoints in configured priority order (`lan` -> `tailscale` -> `edge`)
 * with a tight timeout (default 500 ms) and returns the first reachable route.
 */
export async function resolveFastestRoute(
  candidates: Array<{ route: RouteKind; url: string }>,
  opts?: { timeoutMs?: number; probePath?: string; fetchImpl?: typeof fetch },
): Promise<RouteProbeResult | null> {
  const timeoutMs = opts?.timeoutMs ?? 500;
  const probePath = opts?.probePath ?? "/healthz";
  const fetchImpl = opts?.fetchImpl ?? fetch;

  for (const cand of candidates) {
    const started = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${cand.url.replace(/\/+$/, "")}${probePath}`, {
        method: "GET",
        signal: ac.signal,
      });
      if (res.ok) {
        return { route: cand.route, url: cand.url, ok: true, latencyMs: Date.now() - started };
      }
    } catch {
      // Try next route in priority order.
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
