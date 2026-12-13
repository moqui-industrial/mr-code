import type {
  PullRequestActor,
  PullRequestChecksState,
  PullRequestComment,
  PullRequestMergeability,
  PullRequestMergeMethod,
  PullRequestOverviewThread,
  PullRequestReviewCommentDraft,
  PullRequestReviewDecision,
  PullRequestReviewThread,
  PullRequestState,
} from "@t3tools/contracts";
import { sortChecks } from "@t3tools/source-control-core/server/pullRequestChecks";
import type {
  ProviderChangeRequest,
  ProviderChangeRequestActivity,
  ProviderCheck,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { smithyMergeRequestUrl } from "../shared/definition.ts";

// Moqui sends every value it may lack as null, timestamps as epoch milliseconds in text, and
// numbers as JSON numbers. Fields a reader does not need may be absent from older servers.
const Text = Schema.optional(Schema.NullOr(Schema.String));
const Int = Schema.optional(Schema.NullOr(Schema.Number));
const Flag = Schema.optional(Schema.NullOr(Schema.Union([Schema.Boolean, Schema.String])));
const Moment = Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number])));

export const SmithyRepository = Schema.Struct({
  repositoryId: Schema.String,
  repositoryPath: Text,
  defaultBranch: Text,
  archived: Flag,
  access: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ canView: Flag, canCreate: Flag, canUpdate: Flag, canDelete: Flag }),
    ),
  ),
  cloneUrls: Schema.optional(Schema.NullOr(Schema.Struct({ httpsUrl: Text, sshUrl: Text }))),
});
export type SmithyRepository = typeof SmithyRepository.Type;

/** `hosting/repository?url=`: the repository a clone or page URL names. */
export const SmithyResolvedRepository = Schema.Struct({
  found: Flag,
  repository: Schema.optional(Schema.NullOr(SmithyRepository)),
});

export const SmithyRepositoryAnswer = Schema.Struct({ repository: SmithyRepository });

/** `hosting/offer`: who the credential signs in as. */
export const SmithyOffer = Schema.Struct({
  offer: Schema.Struct({
    baseUrl: Text,
    user: Schema.optional(Schema.NullOr(Schema.Struct({ signedIn: Flag, username: Text }))),
  }),
});

const Reviewer = Schema.Struct({
  userId: Schema.String,
  name: Text,
  statusId: Text,
  reviewNote: Text,
  reviewedDate: Moment,
  ofCurrentHead: Flag,
  approvalCounts: Flag,
});
export type SmithyReviewer = typeof Reviewer.Type;

const MergeRequestFields = {
  mergeRequestId: Schema.String,
  repositoryId: Schema.String,
  mergeRequestNum: Schema.Number,
  title: Schema.String,
  sourceRef: Text,
  targetRef: Text,
  statusId: Schema.String,
  sourceRepositoryId: Text,
  pushedForReview: Flag,
  authorUserId: Text,
  authorName: Text,
  createdDate: Moment,
  lastUpdatedDate: Moment,
  headCommitId: Text,
  mergeableEnumId: Text,
};

/** A row of `find#MergeRequests`. */
export const SmithyMergeRequestRow = Schema.Struct({
  ...MergeRequestFields,
  checkState: Text,
  reviewerList: Schema.optional(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ userId: Schema.String, name: Text, statusId: Text })),
    ),
  ),
});
export type SmithyMergeRequestRow = typeof SmithyMergeRequestRow.Type;

export const SmithyMergeRequestList = Schema.Struct({
  mergeRequestList: Schema.Array(SmithyMergeRequestRow),
  mergeRequestListCount: Int,
});

const CommitStatus = Schema.Struct({
  commitStatusId: Text,
  context: Schema.String,
  state: Text,
  targetUrl: Text,
  description: Text,
  createdDate: Moment,
});
export type SmithyCommitStatus = typeof CommitStatus.Type;

/** `get#MergeRequest`. */
export const SmithyMergeRequestDetail = Schema.Struct({
  mergeRequest: Schema.Struct({
    ...MergeRequestFields,
    description: Text,
    baseCommitId: Text,
    mergedDate: Moment,
    mergedByUserId: Text,
    mergedByName: Text,
    mergeCommitId: Text,
    closedDate: Moment,
    mergeMethodEnumId: Text,
    conflictPathList: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  reviewerList: Schema.optional(Schema.NullOr(Schema.Array(Reviewer))),
  approvalCount: Int,
  checkState: Text,
  checkList: Schema.optional(Schema.NullOr(Schema.Array(CommitStatus))),
  branchRules: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requiredApprovals: Int,
        requiredStatusContexts: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        allowedMergeMethods: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      }),
    ),
  ),
  mergeMethodEnumId: Text,
  missingList: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  canEdit: Flag,
  canMerge: Flag,
});
export type SmithyMergeRequestDetail = typeof SmithyMergeRequestDetail.Type;

const DiffLine = Schema.Struct({
  tag: Schema.String,
  oldNo: Int,
  newNo: Int,
  text: Schema.String,
});

const DiffHunk = Schema.Struct({
  oldStart: Schema.Number,
  oldLines: Schema.Number,
  newStart: Schema.Number,
  newLines: Schema.Number,
  lines: Schema.Array(DiffLine),
});

const DiffFile = Schema.Struct({
  path: Schema.String,
  changeType: Schema.String,
  oldObjectId: Text,
  newObjectId: Text,
  binary: Flag,
  tooLarge: Flag,
  insertions: Int,
  deletions: Int,
  diffOmitted: Flag,
  hunks: Schema.optional(Schema.NullOr(Schema.Array(DiffHunk))),
});
export type SmithyDiffFile = typeof DiffFile.Type;

const Commit = Schema.Struct({
  commitId: Schema.String,
  summary: Text,
  authorName: Text,
  authorEmail: Text,
  authorDate: Moment,
  committerDate: Moment,
});

/** `get#MergeRequestDiff`, as `get#GitCompare` answers. */
export const SmithyDiff = Schema.Struct({
  baseCommitId: Text,
  headCommitId: Text,
  mergeBaseId: Text,
  aheadBy: Int,
  behindBy: Int,
  commitList: Schema.optional(Schema.NullOr(Schema.Array(Commit))),
  fileList: Schema.optional(Schema.NullOr(Schema.Array(DiffFile))),
  insertions: Int,
  deletions: Int,
});
export type SmithyDiff = typeof SmithyDiff.Type;

const ThreadComment = Schema.Struct({
  commentId: Schema.Union([Schema.String, Schema.Number]),
  authorName: Text,
  entryDate: Moment,
  body: Text,
});

export const SmithyThreads = Schema.Struct({
  threadList: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          threadId: Schema.Union([Schema.String, Schema.Number]),
          path: Text,
          oldLine: Int,
          newLine: Int,
          outdated: Flag,
          resolved: Flag,
          commentList: Schema.optional(Schema.NullOr(Schema.Array(ThreadComment))),
        }),
      ),
    ),
  ),
  threadsAvailable: Flag,
});
export type SmithyThreads = typeof SmithyThreads.Type;

const PipelineRun = Schema.Struct({
  pipelineRunId: Schema.String,
  runNum: Schema.Number,
  pipelineName: Text,
  commitId: Text,
  statusId: Text,
  approvalState: Text,
  createdDate: Moment,
});

export const SmithyPipelineRuns = Schema.Struct({
  runList: Schema.optional(Schema.NullOr(Schema.Array(PipelineRun))),
});

const JobRun = Schema.Struct({
  jobRunId: Schema.String,
  jobName: Text,
  matrixKey: Text,
  context: Text,
  statusId: Text,
  statusMessage: Text,
  superseded: Flag,
  commitStatusId: Text,
  startedDate: Moment,
  logBytes: Int,
});
export type SmithyJobRun = typeof JobRun.Type;

export const SmithyPipelineRun = Schema.Struct({
  run: PipelineRun,
  jobList: Schema.optional(Schema.NullOr(Schema.Array(JobRun))),
});
export type SmithyPipelineRun = typeof SmithyPipelineRun.Type;

export const SmithyJob = Schema.Struct({ job: JobRun });

export const SmithyJobLog = Schema.Struct({
  chunkList: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ text: Text })))),
  text: Text,
  nextOffset: Int,
  logBytes: Int,
  finished: Flag,
});

export const SmithyCreated = Schema.Struct({ mergeRequestNum: Int, mergeRequestId: Text });

export const isYes = (value: boolean | string | null | undefined) =>
  value === true || value === "Y" || value === "y" || value === "true";

/** ISO text of a Moqui timestamp: epoch milliseconds, as text or a number, or ISO text. */
export function iso(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim();
  const parsed = /^-?\d+$/u.test(text)
    ? DateTime.make(Number(text))
    : // Text without an offset is UTC, as Moqui reads it.
      DateTime.make(/[zZ]|[+-]\d\d:?\d\d$/u.test(text) ? text : `${text.replace(" ", "T")}Z`);
  return Option.match(parsed, { onNone: () => null, onSome: DateTime.formatIso });
}

const EPOCH = DateTime.formatIso(DateTime.makeUnsafe(0));

export function stateOf(statusId: string): PullRequestState {
  return statusId === "GmrMerged" ? "merged" : statusId === "GmrClosed" ? "closed" : "open";
}

export function mergeabilityOf(enumId: string | null | undefined): PullRequestMergeability {
  return enumId === "GmaMergeable"
    ? "mergeable"
    : enumId === "GmaConflict"
      ? "conflicting"
      : "unknown";
}

export function checksStateFromStatus(
  state: string | null | undefined,
): PullRequestChecksState | null {
  return state === "success"
    ? "passing"
    : state === "failure" || state === "error"
      ? "failing"
      : state === "pending"
        ? "pending"
        : null;
}

/** Smithy names people by user id and full name; there is no public login to show. */
export function toActor(
  userId: string | null | undefined,
  name: string | null | undefined,
): PullRequestActor | null {
  const login = (name?.trim() || userId?.trim()) ?? "";
  return login === "" ? null : { login, name: name?.trim() || null, avatarUrl: null };
}

/** Requested reviewers who have not reviewed yet, the rest by their latest verdict. */
export function reviewDecisionOf(
  reviewers: ReadonlyArray<{ readonly statusId?: string | null | undefined }>,
): PullRequestReviewDecision | null {
  if (reviewers.some((reviewer) => reviewer.statusId === "GmrrChangesRequested"))
    return "changes-requested";
  if (reviewers.some((reviewer) => reviewer.statusId === "GmrrApproved")) return "approved";
  if (reviewers.some((reviewer) => reviewer.statusId === "GmrrRequested")) return "review-required";
  return null;
}

interface RepositoryOnHost {
  readonly host: string;
  readonly repository: string;
}

type MergeRequestFields = Omit<SmithyMergeRequestRow, "checkState" | "reviewerList">;

/** One whose head is not a branch of the repository: from a fork, or pushed for review. */
export const ownHead = (row: Pick<MergeRequestFields, "sourceRepositoryId" | "pushedForReview">) =>
  (row.sourceRepositoryId ?? "") !== "" || isYes(row.pushedForReview);

export function toChangeRequest(
  row: MergeRequestFields & {
    readonly checkState?: string | null | undefined;
    readonly reviewerList?:
      | ReadonlyArray<{ readonly userId: string; readonly statusId?: string | null | undefined }>
      | null
      | undefined;
  },
  target: RepositoryOnHost,
): ProviderChangeRequest {
  const createdAt = iso(row.createdDate) ?? EPOCH;
  const reviewers = row.reviewerList ?? [];
  const decision = reviewDecisionOf(reviewers);
  const checks = checksStateFromStatus(row.checkState);
  return {
    number: row.mergeRequestNum,
    title: row.title,
    url: smithyMergeRequestUrl(target.host, target.repository, row.mergeRequestNum),
    author: toActor(row.authorUserId, row.authorName),
    headBranch: row.sourceRef || `merge-requests/${row.mergeRequestNum}`,
    headRepositoryNameWithOwner: ownHead(row) ? null : target.repository,
    baseBranch: row.targetRef ?? "",
    state: stateOf(row.statusId),
    isDraft: row.statusId === "GmrDraft",
    mergeability: mergeabilityOf(row.mergeableEnumId),
    additions: 0,
    deletions: 0,
    createdAt,
    updatedAt: iso(row.lastUpdatedDate) ?? createdAt,
    reviewRequestLogins: reviewers
      .filter((reviewer) => reviewer.statusId === "GmrrRequested")
      .map((reviewer) => reviewer.userId),
    labels: [],
    ...(decision === null ? {} : { reviewDecision: decision }),
    ...(checks === null ? {} : { checksState: checks }),
  };
}

export const MERGE_METHOD_ENUM: Readonly<Record<PullRequestMergeMethod, string>> = {
  merge: "GmmMerge",
  squash: "GmmSquash",
  rebase: "GmmRebase",
  "fast-forward": "GmmFastForward",
};

/** The merge methods a target's branch rules allow; none named means all. */
export function allowedMergeMethods(allowed: ReadonlyArray<string> | null | undefined) {
  const named = new Set(allowed ?? []);
  const allows = (method: PullRequestMergeMethod) =>
    named.size === 0 || named.has(MERGE_METHOD_ENUM[method]);
  return {
    merge: allows("merge"),
    squash: allows("squash"),
    rebase: allows("rebase"),
    "fast-forward": allows("fast-forward"),
  };
}

const STATUS_STATE: Readonly<Record<string, ProviderCheck["status"]>> = {
  success: "success",
  failure: "failure",
  error: "failure",
  pending: "pending",
};

const JOB_STATE: Readonly<Record<string, ProviderCheck["status"]>> = {
  success: "success",
  failure: "failure",
  error: "failure",
  cancelled: "cancelled",
  skipped: "skipped",
  queued: "pending",
  running: "pending",
};

/** The id a check's log and retry are addressed by: one CI job run of the repository. */
export const jobNativeId = (jobRunId: string) => `job:${jobRunId}`;
export const jobRunIdOf = (nativeId: string | undefined) =>
  nativeId?.startsWith("job:") ? nativeId.slice(4) || null : null;

/**
 * The head's commit statuses, the latest of each context, joined with the CI jobs that wrote
 * them, so a job's check carries its log and retry. A status from outside CI keeps its own link.
 */
export function toChecks(input: {
  readonly statuses: ReadonlyArray<SmithyCommitStatus>;
  readonly runs: ReadonlyArray<SmithyPipelineRun>;
  readonly required: ReadonlyArray<string>;
}): ReadonlyArray<ProviderCheck> {
  const jobsByContext = new Map<
    string,
    { readonly job: SmithyJobRun; readonly run: SmithyPipelineRun["run"] }
  >();
  // Runs come newest first; a newer attempt of a context wins.
  for (const { run, jobList } of input.runs)
    for (const job of jobList ?? []) {
      if (isYes(job.superseded)) continue;
      const context = job.context ?? `ci/${run.pipelineName ?? ""}/${job.jobName ?? ""}`;
      if (!jobsByContext.has(context)) jobsByContext.set(context, { job, run });
    }
  const required = new Set(input.required);
  const checks: Array<ProviderCheck> = [];
  const seen = new Set<string>();
  for (const status of input.statuses) {
    if (seen.has(status.context)) continue;
    seen.add(status.context);
    const ran = jobsByContext.get(status.context);
    checks.push({
      name: status.context,
      status: STATUS_STATE[status.state ?? ""] ?? "neutral",
      description: status.description?.trim() || null,
      url: status.targetUrl?.trim() || null,
      ...(ran === undefined ? {} : { nativeId: jobNativeId(ran.job.jobRunId) }),
      ...(required.has(status.context) ? { required: true } : {}),
    });
  }
  // A job that has written no status yet, such as one waiting for approval, still shows.
  for (const [context, { job, run }] of jobsByContext) {
    if (seen.has(context)) continue;
    seen.add(context);
    checks.push({
      name: context,
      status:
        run.approvalState === "waiting"
          ? "action-required"
          : (JOB_STATE[job.statusId ?? ""] ?? "pending"),
      description: job.statusMessage?.trim() || null,
      url: null,
      nativeId: jobNativeId(job.jobRunId),
      ...(required.has(context) ? { required: true } : {}),
    });
  }
  // Sorting keeps each check's object, native id included.
  return sortChecks(checks) as ReadonlyArray<ProviderCheck>;
}

export function checksStateOf(
  checks: ReadonlyArray<Pick<ProviderCheck, "status">>,
): PullRequestChecksState | null {
  const statuses = new Set(checks.map((check) => check.status));
  if (statuses.has("failure") || statuses.has("cancelled")) return "failing";
  if (statuses.has("pending") || statuses.has("action-required")) return "pending";
  return statuses.has("success") ? "passing" : null;
}

const LINE_PREFIX: Readonly<Record<string, string>> = { equal: " ", delete: "-", insert: "+" };

/** One file of a Smithy compare as a unified patch section; null for a file with no hunks. */
export function filePatch(file: SmithyDiffFile): string | null {
  const path = file.path;
  const header = [`diff --git a/${path} b/${path}`];
  if (file.changeType === "added") header.push("new file mode 100644");
  if (file.changeType === "deleted") header.push("deleted file mode 100644");
  if (isYes(file.binary)) {
    header.push(
      `Binary files ${file.changeType === "added" ? "/dev/null" : `a/${path}`} and ${file.changeType === "deleted" ? "/dev/null" : `b/${path}`} differ`,
    );
    return `${header.join("\n")}\n`;
  }
  const hunks = file.hunks ?? [];
  if (hunks.length === 0) return null;
  header.push(file.changeType === "added" ? "--- /dev/null" : `--- a/${path}`);
  header.push(file.changeType === "deleted" ? "+++ /dev/null" : `+++ b/${path}`);
  const body = hunks.flatMap((hunk) => [
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    ...hunk.lines.map(
      (line) => `${LINE_PREFIX[line.tag] ?? " "}${line.text.replace(/\r?\n$/u, "")}`,
    ),
  ]);
  return `${[...header, ...body].join("\n")}\n`;
}

export function toPatch(diff: SmithyDiff): {
  readonly patch: string;
  readonly omitted: ReadonlyArray<{ path: string; additions: number; deletions: number }>;
} {
  const sections: Array<string> = [];
  const omitted: Array<{ path: string; additions: number; deletions: number }> = [];
  for (const file of diff.fileList ?? []) {
    const section = isYes(file.diffOmitted) || isYes(file.tooLarge) ? null : filePatch(file);
    if (section === null) {
      if (isYes(file.diffOmitted) || isYes(file.tooLarge) || (file.hunks ?? null) === null)
        omitted.push({
          path: file.path,
          additions: file.insertions ?? 0,
          deletions: file.deletions ?? 0,
        });
      continue;
    }
    sections.push(section);
  }
  return { patch: sections.join(""), omitted };
}

const REVIEW_STATE: Readonly<Record<string, string>> = {
  GmrrApproved: "approved",
  GmrrChangesRequested: "changes_requested",
  GmrrCommented: "commented",
};

export function toActivity(input: {
  readonly detail: SmithyMergeRequestDetail;
  readonly threads: SmithyThreads;
  readonly diff: SmithyDiff | null;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
}): ProviderChangeRequestActivity {
  const page = smithyMergeRequestUrl(input.host, input.repository, input.number);
  const comments: Array<PullRequestComment> = [];
  for (const reviewer of input.detail.reviewerList ?? []) {
    const state = REVIEW_STATE[reviewer.statusId ?? ""];
    const at = iso(reviewer.reviewedDate);
    if (state === undefined || at === null) continue;
    comments.push({
      id: `review-${reviewer.userId}`,
      kind: "review",
      author: toActor(reviewer.userId, reviewer.name),
      body: reviewer.reviewNote ?? "",
      createdAt: at,
      url: page,
      path: null,
      reviewState: state,
    });
  }
  const reviewThreads: Array<PullRequestReviewThread> = [];
  const overviewThreads: Array<PullRequestOverviewThread> = [];
  for (const thread of input.threads.threadList ?? []) {
    const threadComments = (thread.commentList ?? []).map((comment) => ({
      id: String(comment.commentId),
      author: toActor(null, comment.authorName),
      body: comment.body ?? "",
      createdAt: iso(comment.entryDate) ?? EPOCH,
      url: page,
    }));
    if (threadComments.length === 0) continue;
    const id = String(thread.threadId);
    const common = {
      id,
      isResolved: isYes(thread.resolved),
      isOutdated: isYes(thread.outdated),
      comments: threadComments,
    };
    const path = thread.path?.trim() ?? "";
    if (path === "") {
      overviewThreads.push({ ...common, path: null, line: null, side: "right" });
      for (const comment of threadComments)
        comments.push({ ...comment, kind: "issue-comment", path: null, reviewState: null });
      continue;
    }
    const onNew = (thread.newLine ?? 0) > 0;
    const line = onNew ? thread.newLine! : (thread.oldLine ?? 0);
    reviewThreads.push({
      ...common,
      path,
      line: line > 0 ? line : null,
      side: onNew || !((thread.oldLine ?? 0) > 0) ? "right" : "left",
    });
  }
  comments.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  return {
    author: toActor(input.detail.mergeRequest.authorUserId, input.detail.mergeRequest.authorName),
    comments,
    commentCount: comments.length,
    commentsTruncated: false,
    reviewThreads,
    overviewThreads,
    commits: (input.diff?.commitList ?? []).map((commit) => ({
      oid: commit.commitId,
      messageHeadline: commit.summary ?? "",
      committedDate: iso(commit.committerDate) ?? iso(commit.authorDate) ?? EPOCH,
    })),
  };
}

/** A review draft's line, as `create#ReviewComment` takes it. */
export function toReviewComment(draft: PullRequestReviewCommentDraft, commitId: string | null) {
  const position = draft.position;
  const side =
    position.kind === "added"
      ? { newLine: position.newLine }
      : position.kind === "deleted"
        ? { oldLine: position.oldLine }
        : position.side === "left"
          ? { oldLine: position.oldLine }
          : { newLine: position.newLine };
  return {
    body: draft.body,
    path: draft.path,
    ...side,
    ...(commitId === null ? {} : { commitId }),
  };
}
