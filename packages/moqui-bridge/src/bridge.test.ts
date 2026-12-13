import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  buildD100GpuContainerSpec,
  MoquiClusterClient,
  MoquiForgeClient,
  normalizeChangeRequestUrl,
  resolveFastestRoute,
} from "./index.ts";

NodeTest.test("normalizeChangeRequestUrl handles both Smithy MRs and GitHub PRs", () => {
  const smithy = normalizeChangeRequestUrl("https://smithy.lab.local/acme/app/mr/7?tab=diff");
  NodeAssert.deepEqual(smithy, {
    hostKind: "smithy",
    host: "smithy.lab.local",
    repo: "acme/app",
    number: 7,
    url: "https://smithy.lab.local/acme/app/mr/7",
  });

  const gh = normalizeChangeRequestUrl("https://github.com/moqui/mr-code/pull/42/files");
  NodeAssert.deepEqual(gh, {
    hostKind: "github",
    host: "github.com",
    repo: "moqui/mr-code",
    number: 42,
    url: "https://github.com/moqui/mr-code/pull/42",
  });
});

NodeTest.test(
  "buildD100GpuContainerSpec enforces digest pinning and non-privileged security context",
  () => {
    NodeAssert.throws(() =>
      buildD100GpuContainerSpec({
        name: "gpu-work",
        imageDigest: "python:3.12-slim",
        command: ["python3"],
        gpuCount: 1,
        memoryLimit: "2Gi",
        cpuLimit: "2",
      }),
    );

    const spec = buildD100GpuContainerSpec({
      name: "gpu-work",
      imageDigest: "localhost/gpu-runner@sha256:0123456789abcdef",
      command: ["python3", "/probe.py"],
      gpuCount: 1,
      memoryLimit: "2Gi",
      cpuLimit: "2",
    });
    NodeAssert.equal(spec.securityContext.privileged, false);
    NodeAssert.equal(spec.securityContext.readOnlyRootFilesystem, true);
    NodeAssert.equal(spec.securityContext.runAsUser, 1002);
    NodeAssert.equal(spec.resources.limits["nvidia.com/gpu"], "1");
  },
);

NodeTest.test("resolveFastestRoute falls over from unreachable LAN to Tailscale", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("http://lan.invalid")) {
      throw new Error("ECONNREFUSED");
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const chosen = await resolveFastestRoute(
    [
      { route: "lan", url: "http://lan.invalid:8080" },
      { route: "tailscale", url: "http://control.example.ts.net:8080" },
    ],
    { fetchImpl: fakeFetch, timeoutMs: 200 },
  );
  NodeAssert.equal(chosen?.route, "tailscale");
  NodeAssert.equal(chosen?.ok, true);
});

const LIVE_CONTROL = process.env.MOQUI_LAB_CONTROL_URL;
const LIVE_EGRESS = process.env.MOQUI_LAB_EGRESS_URL;

NodeTest.test(
  "live integration against kind-moqui-lab control plane and moqui-egress dual-forge router",
  { skip: !LIVE_CONTROL || !LIVE_EGRESS },
  async () => {
    const cluster = new MoquiClusterClient(LIVE_CONTROL!);
    const ready = await cluster.readyz();
    NodeAssert.equal(ready.ready, true);
    NodeAssert.equal(ready.postgres, "reachable");

    const desc = await cluster.descriptor();
    NodeAssert.equal(desc.protocol, 1);
    NodeAssert.ok(desc.gpuResources.includes("nvidia.com/gpu"));

    const nodes = await cluster.clusterStatus();
    NodeAssert.ok(nodes.length >= 1);
    NodeAssert.equal(nodes[0].ready, true);

    const forge = new MoquiForgeClient(LIVE_EGRESS!);
    const repos = await forge.listRepos();
    NodeAssert.ok(repos.some((r) => r.repo === "acme/app" && r.stage === "smithy"));
    NodeAssert.ok(repos.some((r) => r.repo === "acme/gh-app" && r.stage === "github"));

    // Smithy repo allows smithy.mr.view and refuses gh.pr.view.
    const smithyOk = await forge.callCli({
      runId: "mr-code-e2e",
      attempt: 1,
      operation: "smithy.mr.view",
      args: { repo: "acme/app", number: 7 },
      labAutoGrant: true,
    });
    NodeAssert.equal(smithyOk.status, 200);
    NodeAssert.equal(smithyOk.ok, true);

    const ghRefused = await forge.callCli({
      runId: "mr-code-e2e",
      attempt: 1,
      operation: "gh.pr.view",
      args: { repo: "acme/app", number: 7 },
      labAutoGrant: true,
    });
    NodeAssert.equal(ghRefused.status, 403);

    // GitHub repo allows gh.pr.view, promotes through all 4 stages, then rolls back cleanly.
    const ghOk = await forge.callCli({
      runId: "mr-code-e2e",
      attempt: 1,
      operation: "gh.pr.view",
      args: { repo: "acme/gh-app", number: 11 },
      labAutoGrant: true,
    });
    NodeAssert.equal(ghOk.status, 200);

    for (const want of ["dual_github_primary", "dual_smithy_primary", "smithy"] as const) {
      const p = await forge.promote("acme/gh-app", { mirrorLagCommits: 0, targetCiGreen: true });
      NodeAssert.equal(p.stage, want);
    }
    const ghNowBlocked = await forge.callCli({
      runId: "mr-code-e2e",
      attempt: 1,
      operation: "gh.pr.view",
      args: { repo: "acme/gh-app", number: 11 },
      labAutoGrant: true,
    });
    NodeAssert.equal(ghNowBlocked.status, 403);

    for (const want of ["dual_smithy_primary", "dual_github_primary", "github"] as const) {
      const rb = await forge.rollback("acme/gh-app");
      NodeAssert.equal(rb.stage, want);
    }
  },
);
