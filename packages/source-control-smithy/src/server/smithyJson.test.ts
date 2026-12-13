import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { problemText, reasonFor } from "./SmithyApi.ts";
import { fileTokens, pickToken } from "./SmithyCredentials.ts";
import * as Json from "./smithyJson.ts";

const decode = <S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  value: unknown,
) => Schema.decodeUnknownSync(schema)(value);

const TARGET = { host: "code.example.org", repository: "team/app" };
const HEAD = "b".repeat(40);

// As Moqui sends them: nulls kept, timestamps as epoch milliseconds in text.
const row = {
  mergeRequestId: "100001",
  repositoryId: "TEAM_APP",
  mergeRequestNum: 4,
  title: "Add the widget",
  sourceRef: "feature/widget",
  targetRef: "main",
  statusId: "GmrDraft",
  sourceRepositoryId: null,
  pushedForReview: false,
  reviewTopic: null,
  hiddenDate: null,
  authorUserId: "EX_JOHN",
  authorName: "John Doe",
  createdDate: "1765500000000",
  lastUpdatedDate: "1765503600000",
  headCommitId: HEAD,
  mergeableEnumId: "GmaConflict",
  checkState: "failure",
  reviewerList: [
    { userId: "EX_JANE", name: "Jane", statusId: "GmrrRequested" },
    { userId: "EX_BOB", name: "Bob", statusId: "GmrrApproved" },
  ],
};

describe("Smithy merge request rows", () => {
  it("map to change requests", () => {
    const decoded = decode(Json.SmithyMergeRequestList, {
      mergeRequestList: [row],
      mergeRequestListCount: 1,
    });
    expect(Json.toChangeRequest(decoded.mergeRequestList[0]!, TARGET)).toEqual({
      number: 4,
      title: "Add the widget",
      url: "https://code.example.org/team/app/-/merge-requests/4",
      author: { login: "John Doe", name: "John Doe", avatarUrl: null },
      headBranch: "feature/widget",
      headRepositoryNameWithOwner: "team/app",
      baseBranch: "main",
      state: "open",
      isDraft: true,
      mergeability: "conflicting",
      additions: 0,
      deletions: 0,
      createdAt: "2025-12-12T00:40:00.000Z",
      updatedAt: "2025-12-12T01:40:00.000Z",
      reviewRequestLogins: ["EX_JANE"],
      labels: [],
      reviewDecision: "approved",
      checksState: "failing",
    });
  });

  it("name a fork's or a pushed head by no repository", () => {
    const pushed = decode(Json.SmithyMergeRequestRow, {
      ...row,
      sourceRef: null,
      pushedForReview: "Y",
      statusId: "GmrMerged",
    });
    expect(Json.toChangeRequest(pushed, TARGET)).toMatchObject({
      headBranch: "merge-requests/4",
      headRepositoryNameWithOwner: null,
      state: "merged",
      isDraft: false,
    });
  });

  it("read Moqui's timestamps in each form", () => {
    expect(Json.iso("1765500000000")).toBe("2025-12-12T00:40:00.000Z");
    expect(Json.iso(1765500000000)).toBe("2025-12-12T00:40:00.000Z");
    expect(Json.iso("2025-12-12 00:40:00.000")).toBe("2025-12-12T00:40:00.000Z");
    expect(Json.iso("2025-12-12T01:40:00+01:00")).toBe("2025-12-12T00:40:00.000Z");
    expect(Json.iso(null)).toBeNull();
    expect(Json.iso("soon")).toBeNull();
  });
});

describe("Smithy checks", () => {
  const run = {
    run: {
      pipelineRunId: "R1",
      runNum: 9,
      pipelineName: "build",
      commitId: HEAD,
      statusId: "running",
      approvalState: "none",
      createdDate: "1765500000000",
    },
    jobList: [
      {
        jobRunId: "J1",
        jobName: "test",
        matrixKey: null,
        context: "ci/build/test",
        statusId: "failure",
        statusMessage: "exit 1",
        superseded: false,
        commitStatusId: "S1",
      },
      {
        jobRunId: "J2",
        jobName: "lint",
        context: "ci/build/lint",
        statusId: "queued",
        superseded: false,
      },
      { jobRunId: "J0", jobName: "test", context: "ci/build/test", superseded: true },
    ],
  };

  it("join commit statuses with the CI jobs that wrote them", () => {
    const checks = Json.toChecks({
      statuses: [
        {
          commitStatusId: "S1",
          context: "ci/build/test",
          state: "failure",
          targetUrl: "https://code.example.org/team/app/-/pipelines/9",
          description: "Tests failed",
        },
        {
          commitStatusId: "S2",
          context: "agreement/cla",
          state: "success",
          targetUrl: null,
          description: null,
        },
      ],
      runs: [decode(Json.SmithyPipelineRun, run)],
      required: ["ci/build/test"],
    });
    expect(checks).toEqual(
      expect.arrayContaining([
        {
          name: "ci/build/test",
          status: "failure",
          description: "Tests failed",
          url: "https://code.example.org/team/app/-/pipelines/9",
          nativeId: "job:J1",
          required: true,
        },
        { name: "agreement/cla", status: "success", description: null, url: null },
        {
          name: "ci/build/lint",
          status: "pending",
          description: null,
          url: null,
          nativeId: "job:J2",
        },
      ]),
    );
    expect(checks).toHaveLength(3);
    expect(Json.checksStateOf(checks)).toBe("failing");
    expect(Json.jobRunIdOf("job:J1")).toBe("J1");
    expect(Json.jobRunIdOf(undefined)).toBeNull();
  });

  it("show a run waiting for approval as action required", () => {
    const waiting = decode(Json.SmithyPipelineRun, {
      ...run,
      run: { ...run.run, approvalState: "waiting" },
    });
    const [check] = Json.toChecks({ statuses: [], runs: [waiting], required: [] });
    expect(check?.status).toBe("action-required");
  });
});

describe("Smithy diffs", () => {
  const diff = decode(Json.SmithyDiff, {
    baseCommitId: "a".repeat(40),
    headCommitId: HEAD,
    behindBy: 0,
    insertions: 2,
    deletions: 1,
    commitList: [{ commitId: HEAD, summary: "Add the widget", committerDate: "1765500000000" }],
    fileList: [
      {
        path: "src/app.ts",
        changeType: "modified",
        binary: false,
        tooLarge: false,
        insertions: 1,
        deletions: 1,
        hunks: [
          {
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 2,
            lines: [
              { tag: "equal", oldNo: 1, newNo: 1, text: "const a = 1;" },
              { tag: "delete", oldNo: 2, newNo: null, text: "const b = 2;" },
              { tag: "insert", oldNo: null, newNo: 2, text: "const b = 3;" },
            ],
          },
        ],
      },
      {
        path: "new.txt",
        changeType: "added",
        insertions: 1,
        deletions: 0,
        hunks: [
          {
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 1,
            lines: [{ tag: "insert", newNo: 1, text: "hello" }],
          },
        ],
      },
      {
        path: "big.json",
        changeType: "modified",
        insertions: 9000,
        deletions: 0,
        diffOmitted: true,
      },
    ],
  });

  it("become a unified patch, with withheld files counted", () => {
    const { patch, omitted } = Json.toPatch(diff);
    expect(patch).toBe(
      [
        "diff --git a/src/app.ts b/src/app.ts",
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -1,2 +1,2 @@",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 3;",
        "diff --git a/new.txt b/new.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/new.txt",
        "@@ -0,0 +1,1 @@",
        "+hello",
        "",
      ].join("\n"),
    );
    expect(omitted).toEqual([{ path: "big.json", additions: 9000, deletions: 0 }]);
  });
});

describe("Smithy activity", () => {
  it("maps reviews, merge request threads and line threads", () => {
    const detail = decode(Json.SmithyMergeRequestDetail, {
      mergeRequest: { ...row, description: "Body" },
      reviewerList: [
        {
          userId: "EX_BOB",
          name: "Bob",
          statusId: "GmrrApproved",
          reviewNote: "Looks good",
          reviewedDate: "1765507200000",
        },
      ],
      checkList: [],
    });
    const threads = decode(Json.SmithyThreads, {
      threadsAvailable: true,
      threadList: [
        {
          threadId: 11,
          path: null,
          resolved: false,
          commentList: [
            { commentId: 1, authorName: "Jane", entryDate: "1765503600000", body: "Hi" },
          ],
        },
        {
          threadId: "12",
          path: "src/app.ts",
          oldLine: 2,
          newLine: null,
          outdated: "Y",
          resolved: true,
          commentList: [
            { commentId: "2", authorName: "Jane", entryDate: "1765504000000", body: "Why?" },
          ],
        },
      ],
    });
    const activity = Json.toActivity({
      detail,
      threads,
      diff: null,
      host: TARGET.host,
      repository: TARGET.repository,
      number: 4,
    });
    expect(activity.comments.map((comment) => [comment.kind, comment.body])).toEqual([
      ["issue-comment", "Hi"],
      ["review", "Looks good"],
    ]);
    expect(activity.overviewThreads).toHaveLength(1);
    expect(activity.reviewThreads).toEqual([
      expect.objectContaining({
        id: "12",
        path: "src/app.ts",
        line: 2,
        side: "left",
        isResolved: true,
        isOutdated: true,
      }),
    ]);
  });

  it("turns a review draft into a line comment", () => {
    expect(
      Json.toReviewComment(
        { path: "src/app.ts", position: { kind: "added", newLine: 5 }, body: "Nit" } as never,
        HEAD,
      ),
    ).toEqual({ body: "Nit", path: "src/app.ts", newLine: 5, commitId: HEAD });
  });
});

describe("Smithy merge rules", () => {
  it("allow every method when the branch rules name none", () => {
    expect(Json.allowedMergeMethods(null)).toEqual({
      merge: true,
      squash: true,
      rebase: true,
      "fast-forward": true,
    });
    expect(Json.allowedMergeMethods(["GmmSquash"])).toMatchObject({ merge: false, squash: true });
  });
});

describe("Smithy errors", () => {
  it("read Moqui's error answer", () => {
    expect(
      problemText('{"errorCode":401,"errors":"User must be logged in to call service x"}'),
    ).toBe("User must be logged in to call service x");
    expect(reasonFor(400, "No merge request !3 in TEAM_APP")).toBe("not-found");
    expect(reasonFor(500, "User must be logged in to call service x")).toBe("unauthenticated");
    expect(reasonFor(409, "GitStaleRef: the head moved")).toBe("failed");
    expect(problemText("<html>")).toBeUndefined();
  });
});

describe("Smithy credentials", () => {
  const env = { MR_CODE_SMITHY_HOSTS: "code.example.org/code", MR_CODE_SMITHY_TOKEN: "env-token" };
  const file = fileTokens('{"hosts":{"Other.Example:8443":{"token":"file-token"},"bad":{}}}');

  it("read the credentials file by host", () => {
    expect([...file]).toEqual([["other.example", "file-token"]]);
    expect(fileTokens("not json").size).toBe(0);
  });

  it("send tokens only to hosts the user named", () => {
    expect(pickToken({ host: "code.example.org", env, file, saved: null })).toEqual({
      token: "env-token",
      source: "env",
    });
    expect(pickToken({ host: "code.example.org", env, file, saved: "saved" })?.source).toBe(
      "settings",
    );
    expect(pickToken({ host: "other.example", env, file, saved: null })).toEqual({
      token: "file-token",
      source: "file",
    });
    expect(pickToken({ host: "evil.example", env, file, saved: "saved" })).toBeNull();
  });
});
