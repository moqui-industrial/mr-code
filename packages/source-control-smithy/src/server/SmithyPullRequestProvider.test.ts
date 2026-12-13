import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as SmithyApi from "./SmithyApi.ts";
import * as SmithyPullRequestProvider from "./SmithyPullRequestProvider.ts";

const HOST = "code.example.org";
const HEAD = "c".repeat(40);
const REF = { cwd: "/repo", host: HOST, repository: "team/app" };
const MR = "/git/TEAM_APP/mergeRequests/4";

const DETAIL = {
  mergeRequest: {
    mergeRequestId: "100001",
    repositoryId: "TEAM_APP",
    mergeRequestNum: 4,
    title: "Add the widget",
    description: "Body",
    sourceRef: "feature/widget",
    targetRef: "main",
    statusId: "GmrOpen",
    sourceRepositoryId: null,
    pushedForReview: "N",
    authorUserId: "EX_JOHN",
    authorName: "John Doe",
    createdDate: "1765500000000",
    lastUpdatedDate: "1765503600000",
    headCommitId: HEAD,
    mergeableEnumId: "GmaMergeable",
    mergedDate: null,
    closedDate: null,
  },
  reviewerList: [],
  approvalCount: 0,
  checkState: "failure",
  checkList: [
    { commitStatusId: "S1", context: "ci/build/test", state: "failure", targetUrl: null },
  ],
  branchRules: {
    requiredApprovals: 0,
    requiredStatusContexts: [],
    allowedMergeMethods: ["GmmSquash"],
  },
  mergeMethodEnumId: "GmmSquash",
  missingList: [],
  canEdit: true,
  canMerge: true,
};

const GETS: Record<string, unknown> = {
  [MR]: DETAIL,
  [`${MR}/diff?withDiffs=false&withHtml=false`]: {
    behindBy: 2,
    insertions: 3,
    deletions: 1,
    fileList: [{ path: "a.ts", changeType: "modified", insertions: 3, deletions: 1 }],
    commitList: [],
  },
  [`/git/TEAM_APP/pipelines?commitId=${HEAD}&pageSize=8`]: {
    runList: [{ pipelineRunId: "R1", runNum: 9, pipelineName: "build", commitId: HEAD }],
  },
  "/git/TEAM_APP/pipelines/9": {
    run: { pipelineRunId: "R1", runNum: 9, pipelineName: "build", commitId: HEAD },
    jobList: [{ jobRunId: "J1", context: "ci/build/test", statusId: "failure" }],
  },
  "/git/TEAM_APP/jobs/J1": { job: { jobRunId: "J1", logBytes: 20 } },
  "/git/TEAM_APP/jobs/J1/log?offset=0&maxBytes=524288": {
    finished: true,
    text: "\u001b[31mstep 1\u001b[0m\nstep 2\nFAILED\n",
    nextOffset: 20,
  },
  "/git/TEAM_APP/mergeRequests?filter=mine&pageIndex=0&pageSize=2": {
    mergeRequestList: [{ ...DETAIL.mergeRequest, checkState: "success", reviewerList: [] }],
    mergeRequestListCount: 3,
  },
};

const makeProvider = () => {
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const api = SmithyApi.SmithyApi.of({
    request: (input) => {
      const query = new URLSearchParams(
        Object.entries(input.query ?? {}).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, String(value)]],
        ),
      ).toString();
      const key = query === "" ? input.path : `${input.path}?${query}`;
      if ((input.method ?? "GET") !== "GET") {
        writes.push({ method: input.method!, path: key, body: input.body });
        return Effect.succeed("{}");
      }
      return key in GETS
        ? Effect.succeed(JSON.stringify(GETS[key]))
        : Effect.die(`unexpected ${key}`);
    },
    repository: () => Effect.succeed({ repositoryId: "TEAM_APP" }),
    viewer: () => Effect.succeed("john"),
  });
  return SmithyPullRequestProvider.make.pipe(
    Effect.provideService(SmithyApi.SmithyApi, api),
    Effect.map((provider) => ({ provider, writes })),
  );
};

describe("SmithyPullRequestProvider", () => {
  it.effect("reads a merge request with its checks, rules and permissions", () =>
    Effect.gen(function* () {
      const { provider } = yield* makeProvider();
      const detail = yield* provider.getChangeRequest({ ...REF, number: 4 });
      assert.strictEqual(detail.url, "https://code.example.org/team/app/-/merge-requests/4");
      assert.strictEqual(detail.body, "Body");
      assert.strictEqual(detail.additions, 3);
      assert.strictEqual(detail.changedFiles, 1);
      assert.strictEqual(detail.baseComparison, "behind");
      assert.deepStrictEqual(detail.mergeCapabilities, {
        merge: false,
        squash: true,
        rebase: false,
        "fast-forward": false,
      });
      assert.deepStrictEqual(detail.viewerPermissions.actions, ["merge", "close"]);
      assert.deepStrictEqual(
        detail.checks.map((check) => [check.name, check.status, check.nativeId]),
        [["ci/build/test", "failure", "job:J1"]],
      );
    }),
  );

  it.effect("pages the author's merge requests", () =>
    Effect.gen(function* () {
      const { provider } = yield* makeProvider();
      const page = yield* provider.listChangeRequests({
        ...REF,
        state: "all",
        involvement: "authored",
        viewer: "john",
        limit: 2,
      });
      assert.strictEqual(page.items.length, 1);
      assert.strictEqual(page.items[0]?.checksState, "passing");
      assert.isTrue(page.continues);
      assert.strictEqual(page.resumeAfter, "1");
    }),
  );

  it.effect("tails a CI job's log and retries the job", () =>
    Effect.gen(function* () {
      const { provider, writes } = yield* makeProvider();
      const check = { name: "ci/build/test", url: null, nativeId: "job:J1" };
      const outside = { name: "agreement/cla", url: "https://ci.example.org/7" };
      const logs = yield* provider.getCheckLogs!({
        ...REF,
        checks: [check, outside],
        tailLines: 2,
      });
      assert.deepStrictEqual(
        logs.map((log) => log.log),
        ["step 2\nFAILED", null],
      );
      assert.isTrue(logs[0]?.truncated);
      const reruns = yield* provider.rerunChecks!({ ...REF, checks: [check, outside] });
      assert.deepStrictEqual(
        reruns.map((rerun) => rerun.rerun),
        [true, false],
      );
      assert.deepStrictEqual(writes, [
        { method: "POST", path: "/git/TEAM_APP/jobs/J1/retry", body: {} },
      ]);
    }),
  );

  it.effect("merges at the head it was shown and reviews with line comments first", () =>
    Effect.gen(function* () {
      const { provider, writes } = yield* makeProvider();
      yield* provider.runAction({
        ...REF,
        number: 4,
        action: "merge",
        mergeMethod: "squash",
        expectedHeadSha: HEAD,
      });
      yield* provider.submitReview({
        ...REF,
        number: 4,
        verdict: "request-changes",
        body: "Please fix",
        comments: [
          { path: "a.ts", position: { kind: "deleted", oldLine: 3 }, body: "Why?" } as never,
        ],
      });
      assert.deepStrictEqual(writes, [
        {
          method: "POST",
          path: `${MR}/merge`,
          body: { mergeMethodEnumId: "GmmSquash", expectedHeadCommitId: HEAD },
        },
        {
          method: "POST",
          path: `${MR}/threads`,
          body: { body: "Why?", path: "a.ts", oldLine: 3, commitId: HEAD },
        },
        {
          method: "POST",
          path: `${MR}/reviews`,
          body: { decision: "request_changes", note: "Please fix" },
        },
      ]);
    }),
  );
});
