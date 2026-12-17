import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  buildD100GpuContainerSpec,
  distillAndDropWorkspace,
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

NodeTest.test(
  "distillAndDropWorkspace uploads direct outputs once and drops only heavy regenerable weight",
  async () => {
    const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mr-code-distill-"));
    try {
      await NodeFSP.mkdir(NodePath.join(tmp, "reports"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(tmp, "target/debug"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(tmp, "node_modules/pkg"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(tmp, "mysql-data"), { recursive: true });

      await NodeFSP.writeFile(NodePath.join(tmp, "reports/summary.md"), "# Run Summary\nOK\n");
      await NodeFSP.writeFile(NodePath.join(tmp, "reports/scores.json"), '{"pass":true}\n');
      await NodeFSP.writeFile(NodePath.join(tmp, "target/debug/libapp.rlib"), "0".repeat(4096));
      await NodeFSP.writeFile(NodePath.join(tmp, "node_modules/pkg/index.js"), "module.exports={}");
      await NodeFSP.writeFile(NodePath.join(tmp, "mysql-data/binlog.000001"), "binlog");
      await NodeFSP.writeFile(NodePath.join(tmp, "input.apk"), "unsigned-apk");

      const uploadedBodies: unknown[] = [];
      const fakeFetch: typeof fetch = async (_input, init) => {
        uploadedBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ runId: "run-1", storedOutputs: 2 }), { status: 200 });
      };

      const result = await distillAndDropWorkspace({
        workspacePath: tmp,
        runId: "run-1",
        conversationId: "thread-1",
        purpose: "eval-check",
        controlPlaneUrl: "https://moqui.example",
        fetchImpl: fakeFetch,
      });

      NodeAssert.equal(result.uploaded, true);
      NodeAssert.equal(uploadedBodies.length, 1);
      const paths = result.payload.outputs.map((o) => o.relativePath).sort();
      NodeAssert.deepEqual(paths, ["reports/scores.json", "reports/summary.md"]);
      NodeAssert.ok(result.bytesFreed >= 4096);
      NodeAssert.deepEqual(result.droppedPaths.sort(), [
        "input.apk",
        "mysql-data",
        "node_modules",
        "target",
      ]);
      // Direct outputs stay intact; heavy dirs are gone.
      await NodeFSP.access(NodePath.join(tmp, "reports/summary.md"));
      await NodeAssert.rejects(NodeFSP.access(NodePath.join(tmp, "target")));
      await NodeAssert.rejects(NodeFSP.access(NodePath.join(tmp, "node_modules")));
      await NodeAssert.rejects(NodeFSP.access(NodePath.join(tmp, "mysql-data")));
      await NodeAssert.rejects(NodeFSP.access(NodePath.join(tmp, "input.apk")));
    } finally {
      await NodeFSP.rm(tmp, { recursive: true, force: true });
    }
  },
);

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
