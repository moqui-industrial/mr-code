export type ForgeStage = "github" | "dual_github_primary" | "dual_smithy_primary" | "smithy";

export interface RepoForgePolicy {
  repo: string;
  stage: ForgeStage;
  mirrorUrl: string | null;
  updatedMs: number;
}

export interface ChangeRequestRef {
  hostKind: "smithy" | "github";
  host: string;
  repo: string;
  number: number;
  url: string;
}

export interface CliCallResult {
  status: number;
  ok: boolean;
  result?: unknown;
  refused?: string;
}

/**
 * Normalize either a Smithy MR URL (`https://smithy.../owner/repo/mr/7`) or a GitHub PR URL
 * (`https://github.com/owner/repo/pull/11`) into one canonical reference.
 */
export function normalizeChangeRequestUrl(raw: string): ChangeRequestRef | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const smithyMatch = u.pathname.match(/^\/([^/]+\/[^/]+)\/mr\/(\d+)(?:\/|$)/);
  if (smithyMatch) {
    const [, repo, num] = smithyMatch;
    const number = Number(num);
    return {
      hostKind: "smithy",
      host: u.host.toLowerCase(),
      repo: repo.toLowerCase(),
      number,
      url: `${u.origin}/${repo}/mr/${number}`,
    };
  }
  const ghMatch = u.pathname.match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/|$)/);
  if (ghMatch) {
    const [, repo, num] = ghMatch;
    const number = Number(num);
    return {
      hostKind: "github",
      host: u.host.toLowerCase(),
      repo: repo.toLowerCase(),
      number,
      url: `${u.origin}/${repo}/pull/${number}`,
    };
  }
  return null;
}

/**
 * HTTP client for `moqui-egress` per-repo chunked GitHub <-> Smithy routing (`/v1/forge/*` + `/v1/cli`).
 */
export class MoquiForgeClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  async listRepos(): Promise<RepoForgePolicy[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/forge/repos`);
    const body = (await res.json()) as { ok?: boolean; repos?: RepoForgePolicy[] };
    if (!res.ok || !body.ok) {
      throw new Error(`listRepos failed (${res.status})`);
    }
    return body.repos ?? [];
  }

  async setStage(
    repo: string,
    stage: ForgeStage,
    mirrorUrl?: string | null,
  ): Promise<RepoForgePolicy> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/forge/set`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, stage, mirrorUrl: mirrorUrl ?? null }),
    });
    const body = (await res.json()) as { ok?: boolean; policy?: RepoForgePolicy; error?: string };
    if (!res.ok || !body.ok || !body.policy) {
      throw new Error(`setStage failed (${res.status}): ${body.error ?? "unknown"}`);
    }
    return body.policy;
  }

  async promote(
    repo: string,
    preflight: { mirrorLagCommits?: number; targetCiGreen?: boolean } = {},
  ): Promise<RepoForgePolicy> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/forge/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        mirrorLagCommits: preflight.mirrorLagCommits ?? 0,
        targetCiGreen: preflight.targetCiGreen ?? true,
      }),
    });
    const body = (await res.json()) as { ok?: boolean; policy?: RepoForgePolicy; error?: string };
    if (!res.ok || !body.ok || !body.policy) {
      throw new Error(`promote failed (${res.status}): ${body.error ?? "unknown"}`);
    }
    return body.policy;
  }

  async rollback(repo: string): Promise<RepoForgePolicy> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/forge/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo }),
    });
    const body = (await res.json()) as { ok?: boolean; policy?: RepoForgePolicy; error?: string };
    if (!res.ok || !body.ok || !body.policy) {
      throw new Error(`rollback failed (${res.status}): ${body.error ?? "unknown"}`);
    }
    return body.policy;
  }

  async callCli(req: {
    runId: string;
    attempt: number;
    operation: string;
    args: Record<string, unknown>;
    labAutoGrant?: boolean;
    grant?: unknown;
    approval?: unknown;
  }): Promise<CliCallResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/cli`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caller: { runId: req.runId, attempt: req.attempt },
        operation: req.operation,
        args: req.args,
        labAutoGrant: req.labAutoGrant ?? false,
        grant: req.grant ?? null,
        approval: req.approval ?? null,
      }),
    });
    const body = (await res.json()) as { ok?: boolean; result?: unknown; refused?: string };
    return { status: res.status, ok: Boolean(body.ok), result: body.result, refused: body.refused };
  }
}
