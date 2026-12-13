import type {
  PullRequestCapabilities,
  PullRequestListState,
  PullRequestViewerPermissions,
} from "@t3tools/contracts";
import {
  PullRequestProviderError,
  tailLogLines,
  type ProviderChangeRequestDetail,
  type ProviderCheckLog,
  type ProviderCheckRerun,
  type ProviderRepositoryRef,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Smithy from "../shared/definition.ts";
import * as SmithyApi from "./SmithyApi.ts";
import * as Json from "./smithyJson.ts";

const KIND = Smithy.definition.kind;

const CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: [...Smithy.definition.changeRequestActions],
  mergeMethods: ["merge", "squash", "rebase", "fast-forward"],
  search: true,
  reactions: false,
  labels: false,
  review: {
    inlineComment: true,
    rangeComment: false,
    reply: true,
    resolve: true,
    verdicts: ["approve", "request-changes", "comment"],
  },
  // Smithy names reviewers by user id, which no list here offers.
  reviewers: { request: false, listCandidates: false },
  edit: { changeRequest: true, comment: false },
  withheldFileDiff: true,
};

/** `find#MergeRequests` gives at most 100 rows a page. */
const MAX_PAGE_SIZE = 100;
/** Runs at the head whose jobs are read, re-runs included. */
const MAX_CI_RUNS = 8;
/** Bounds of one diff read; a larger file is listed with its counts and read on its own. */
const MAX_DIFF_LINES = 20_000;
const MAX_FILE_DIFF_LINES = 5_000;
/** The log bytes read for a tail: enough for a few thousand lines. */
const LOG_TAIL_BYTES = 512 * 1024;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu;

type MergeRequestRef = ProviderRepositoryRef & { readonly number: number };

export const make = Effect.gen(function* () {
  const api = yield* SmithyApi.SmithyApi;

  const failure = (operation: string, detail: string, cause?: unknown) =>
    new PullRequestProviderError({
      provider: KIND,
      operation,
      reason: "failed",
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const toProviderError = (operation: string) => (error: SmithyApi.SmithyApiError) =>
    new PullRequestProviderError({
      provider: KIND,
      operation,
      reason: error.reason,
      detail: error.detail,
      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
      cause: error,
    });

  /** `/git/{repositoryId}`, the prefix of every repository path. */
  const repositoryPath = (operation: string, input: ProviderRepositoryRef) =>
    api.repository(operation, { host: input.host, repository: input.repository }).pipe(
      Effect.map((repository) => `/git/${encodeURIComponent(repository.repositoryId)}`),
      Effect.mapError(toProviderError(operation)),
    );

  const mergeRequestPath = (operation: string, input: MergeRequestRef) =>
    repositoryPath(operation, input).pipe(
      Effect.map((base) => `${base}/mergeRequests/${input.number}`),
    );

  const send = (
    operation: string,
    input: Pick<ProviderRepositoryRef, "host">,
    request: Omit<SmithyApi.SmithyApiRequest, "operation" | "host">,
  ) =>
    api
      .request({ ...request, host: input.host, operation })
      .pipe(Effect.mapError(toProviderError(operation)));

  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    input: Pick<ProviderRepositoryRef, "host">,
    request: Omit<SmithyApi.SmithyApiRequest, "operation" | "host">,
    schema: S,
  ) =>
    send(operation, input, request).pipe(
      Effect.flatMap((raw) =>
        Schema.decodeEffect(Schema.fromJsonString(schema))(raw).pipe(
          Effect.mapError((cause) =>
            failure(operation, "Smithy returned an unreadable response.", cause),
          ),
        ),
      ),
    );

  const readDetail = (operation: string, input: MergeRequestRef) =>
    mergeRequestPath(operation, input).pipe(
      Effect.flatMap((path) => read(operation, input, { path }, Json.SmithyMergeRequestDetail)),
    );

  /** The CI runs of the head, newest first, each with its jobs. */
  const readRuns = Effect.fn("SmithyPullRequestProvider.readRuns")(function* (
    operation: string,
    input: ProviderRepositoryRef,
    headCommitId: string,
  ) {
    const base = yield* repositoryPath(operation, input);
    const listed = yield* read(
      operation,
      input,
      { path: `${base}/pipelines`, query: { commitId: headCommitId, pageSize: MAX_CI_RUNS } },
      Json.SmithyPipelineRuns,
    );
    const runs = (listed.runList ?? [])
      .filter(
        (run) =>
          run.commitId === null || run.commitId === undefined || run.commitId === headCommitId,
      )
      .toSorted((left, right) => right.runNum - left.runNum)
      .slice(0, MAX_CI_RUNS);
    return yield* Effect.forEach(
      runs,
      (run) =>
        read(operation, input, { path: `${base}/pipelines/${run.runNum}` }, Json.SmithyPipelineRun),
      { concurrency: 4 },
    );
  });

  const checksOf = Effect.fn("SmithyPullRequestProvider.checksOf")(function* (
    operation: string,
    input: ProviderRepositoryRef,
    detail: Json.SmithyMergeRequestDetail,
  ) {
    const head = detail.mergeRequest.headCommitId;
    // Without its runs a status still shows; it just has no log or retry here.
    const runs = head
      ? yield* readRuns(operation, input, head).pipe(Effect.orElseSucceed(() => []))
      : [];
    return Json.toChecks({
      statuses: detail.checkList ?? [],
      runs,
      required: detail.branchRules?.requiredStatusContexts ?? [],
    });
  });

  const permissionsOf = (detail: Json.SmithyMergeRequestDetail): PullRequestViewerPermissions => {
    const status = detail.mergeRequest.statusId;
    const open = status === "GmrOpen" || status === "GmrDraft";
    const canEdit = Json.isYes(detail.canEdit);
    return {
      actions: open
        ? [
            ...(status === "GmrDraft" && canEdit ? (["ready"] as const) : []),
            ...(Json.isYes(detail.canMerge) ? (["merge"] as const) : []),
            ...(canEdit ? (["close"] as const) : []),
          ]
        : status === "GmrClosed" && canEdit
          ? ["reopen"]
          : [],
      comment: true,
      resolve: true,
      verdicts: open ? ["approve", "request-changes", "comment"] : ["comment"],
      requestReviewers: false,
      labels: false,
      editChangeRequest: canEdit,
    };
  };

  const toSummary = (detail: Json.SmithyMergeRequestDetail, input: ProviderRepositoryRef) => {
    const mergeRequest = detail.mergeRequest;
    return {
      ...Json.toChangeRequest(
        {
          ...mergeRequest,
          checkState: detail.checkState,
          reviewerList: detail.reviewerList ?? [],
        },
        input,
      ),
      ...(mergeRequest.headCommitId ? { headSha: mergeRequest.headCommitId } : {}),
      mergedAt: Json.iso(mergeRequest.mergedDate),
      closedAt: Json.iso(mergeRequest.closedDate),
    };
  };

  const listStatus = (state: PullRequestListState) =>
    state === "merged"
      ? { filter: "all", statusId: "GmrMerged" }
      : state === "closed"
        ? { filter: "all", statusId: "GmrClosed" }
        : state === "open"
          ? { filter: "open" }
          : { filter: "all" };

  const readDiff = (
    operation: string,
    input: MergeRequestRef,
    query: NonNullable<SmithyApi.SmithyApiRequest["query"]>,
  ) =>
    mergeRequestPath(operation, input).pipe(
      Effect.flatMap((path) =>
        read(operation, input, { path: `${path}/diff`, query }, Json.SmithyDiff),
      ),
    );

  const fileList = (operation: string, input: MergeRequestRef) =>
    readDiff(operation, input, { withDiffs: false, withHtml: false }).pipe(
      Effect.map((diff) => diff.fileList ?? []),
    );

  /** Sign-in and rate-limit failures fail the call; the rest are the one check's. */
  const ownFailure = (error: PullRequestProviderError) =>
    error.reason !== "unauthenticated" && error.reason !== "rate-limited";

  const provider: PullRequestProviderApi = {
    kind: KIND,
    capabilities: CAPABILITIES,
    unavailableRequirement: {
      missing: `Name the Smithy host in ${Smithy.SMITHY_HOSTS_ENV} and give the server an access token in ${Smithy.SMITHY_TOKEN_ENV}, ~/.config/mr-code/smithy.json, or Settings.`,
      unauthenticated:
        "Smithy refused the server's access token. Make a new one (key scope git) and replace it.",
    },

    getViewer: Effect.fn("SmithyPullRequestProvider.getViewer")(function* (input) {
      const host = input.host ?? Smithy.smithyHosts()[0]?.hostname;
      if (host === undefined)
        return yield* failure(
          "getViewer",
          `No Smithy host is named in ${Smithy.SMITHY_HOSTS_ENV}.`,
        );
      const viewer = yield* api.viewer(host).pipe(Effect.mapError(toProviderError("getViewer")));
      if (viewer === null)
        return yield* new PullRequestProviderError({
          provider: KIND,
          operation: "getViewer",
          reason: "unauthenticated",
          detail: `Smithy took no credential for ${host}. Set ${Smithy.SMITHY_TOKEN_ENV} or ~/.config/mr-code/smithy.json.`,
        });
      return viewer;
    }),

    listChangeRequests: Effect.fn("SmithyPullRequestProvider.listChangeRequests")(
      function* (input) {
        const base = yield* repositoryPath("listChangeRequests", input);
        const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, input.limit));
        const pageIndex = Number(input.cursor?.resumeAfter ?? 0);
        const status = listStatus(input.state);
        const filter =
          input.involvement === "authored"
            ? "mine"
            : input.involvement === "reviewing"
              ? "review"
              : status.filter;
        const listed = yield* read(
          "listChangeRequests",
          input,
          {
            path: `${base}/mergeRequests`,
            query: {
              filter,
              ...(status.statusId === undefined ? {} : { statusId: status.statusId }),
              ...(input.query?.trim() ? { text: input.query.trim() } : {}),
              pageIndex: Number.isSafeInteger(pageIndex) && pageIndex > 0 ? pageIndex : 0,
              pageSize,
            },
          },
          Json.SmithyMergeRequestList,
        );
        const page = Number.isSafeInteger(pageIndex) && pageIndex > 0 ? pageIndex : 0;
        const total = listed.mergeRequestListCount ?? null;
        const continues =
          total === null
            ? listed.mergeRequestList.length >= pageSize
            : (page + 1) * pageSize < total;
        return {
          items: listed.mergeRequestList.map((row) => Json.toChangeRequest(row, input)),
          truncated: continues,
          continues,
          cursorAdvance: listed.mergeRequestList.length,
          ...(continues ? { resumeAfter: String(page + 1) } : {}),
        };
      },
    ),

    getChangeRequestSummary: Effect.fn("SmithyPullRequestProvider.getChangeRequestSummary")(
      function* (input) {
        const detail = yield* readDetail("getChangeRequestSummary", input);
        const {
          additions: _additions,
          deletions: _deletions,
          ...summary
        } = toSummary(detail, input);
        return summary;
      },
    ),

    getChangeRequest: Effect.fn("SmithyPullRequestProvider.getChangeRequest")(function* (input) {
      const operation = "getChangeRequest";
      const detail = yield* readDetail(operation, input);
      const [checks, diff] = yield* Effect.all(
        [
          checksOf(operation, input, detail),
          readDiff(operation, input, { withDiffs: false, withHtml: false }).pipe(
            Effect.orElseSucceed(() => null),
          ),
        ],
        { concurrency: 2 },
      );
      const mergeRequest = detail.mergeRequest;
      const files = diff?.fileList ?? [];
      const checksState = Json.checksStateOf(checks);
      const allowed = Json.allowedMergeMethods(detail.branchRules?.allowedMergeMethods);
      const canMerge = Json.isYes(detail.canMerge);
      const behindBy = diff?.behindBy ?? null;
      const result: ProviderChangeRequestDetail = {
        ...toSummary(detail, input),
        body: mergeRequest.description ?? "",
        headSha: mergeRequest.headCommitId ?? null,
        additions: diff?.insertions ?? 0,
        deletions: diff?.deletions ?? 0,
        changedFiles: files.length,
        mergedAt: Json.iso(mergeRequest.mergedDate),
        mergeCommitSha: mergeRequest.mergeCommitId ?? null,
        mergedBy: Json.toActor(mergeRequest.mergedByUserId, mergeRequest.mergedByName),
        closedAt: Json.iso(mergeRequest.closedDate),
        reviewers: (detail.reviewerList ?? []).flatMap(
          (reviewer) => Json.toActor(reviewer.userId, reviewer.name) ?? [],
        ),
        checks,
        ...(checksState === null ? {} : { checksState }),
        mergeCapabilities: {
          merge: canMerge && allowed.merge,
          squash: canMerge && allowed.squash,
          rebase: canMerge && allowed.rebase,
          "fast-forward": canMerge && allowed["fast-forward"],
        },
        viewerPermissions: permissionsOf(detail),
        ...(behindBy === null
          ? {}
          : { baseComparison: behindBy > 0 ? "behind" : "up-to-date", behindBy }),
      };
      return result;
    }),

    getChangeRequestChecks: Effect.fn("SmithyPullRequestProvider.getChangeRequestChecks")(
      function* (input) {
        const detail = yield* readDetail("getChangeRequestChecks", input);
        const checks = yield* checksOf("getChangeRequestChecks", input, detail);
        return { checks, state: Json.stateOf(detail.mergeRequest.statusId) };
      },
    ),

    getChangeRequestActivity: Effect.fn("SmithyPullRequestProvider.getChangeRequestActivity")(
      function* (input) {
        const operation = "getChangeRequestActivity";
        const path = yield* mergeRequestPath(operation, input);
        const [detail, threads, diff] = yield* Effect.all(
          [
            readDetail(operation, input),
            read(operation, input, { path: `${path}/threads` }, Json.SmithyThreads).pipe(
              Effect.orElseSucceed(() => ({ threadList: [], threadsAvailable: false })),
            ),
            readDiff(operation, input, { withDiffs: false, withHtml: false }).pipe(
              Effect.orElseSucceed(() => null),
            ),
          ],
          { concurrency: 3 },
        );
        return Json.toActivity({
          detail,
          threads,
          diff,
          host: input.host,
          repository: input.repository,
          number: input.number,
        });
      },
    ),

    getViewerPermissions: Effect.fn("SmithyPullRequestProvider.getViewerPermissions")(
      function* (input) {
        return permissionsOf(yield* readDetail("getViewerPermissions", input));
      },
    ),

    getDiff: Effect.fn("SmithyPullRequestProvider.getDiff")(function* (input) {
      if (input.commit !== undefined)
        return yield* failure("getDiff", "Smithy cannot show one commit's diff here yet.");
      const diff = yield* readDiff("getDiff", input, {
        withHtml: false,
        ...(input.path === undefined
          ? { maxDiffLines: MAX_DIFF_LINES, maxFileDiffLines: MAX_FILE_DIFF_LINES }
          : { path: input.path }),
      });
      if (input.path !== undefined) {
        const file = (diff.fileList ?? []).find((entry) => entry.path === input.path);
        const section = file === undefined ? null : Json.filePatch(file);
        return { patch: section ?? "", truncated: section === null, nextCursor: null };
      }
      const { patch, omitted } = Json.toPatch(diff);
      return {
        patch,
        truncated: omitted.length > 0,
        nextCursor: null,
        ...(omitted.length === 0 ? {} : { omittedFileStats: omitted, withheldFilesReadable: true }),
      };
    }),

    // Smithy reports no renames: a moved file is a deletion and an addition.
    getDiffFilePaths: Effect.fn("SmithyPullRequestProvider.getDiffFilePaths")(function* (input) {
      if (input.commit !== undefined)
        return yield* failure(
          "getDiffFilePaths",
          "Smithy cannot list one commit's files here yet.",
        );
      const files = yield* fileList("getDiffFilePaths", input);
      return {
        files: files.map((file) => ({ oldPath: file.path, newPath: file.path })),
        nextCursor: null,
      };
    }),

    getFileStats: Effect.fn("SmithyPullRequestProvider.getFileStats")(function* (input) {
      const files = yield* fileList("getFileStats", input);
      return {
        files: files.map((file) => ({
          path: file.path,
          additions: file.insertions ?? 0,
          deletions: file.deletions ?? 0,
        })),
        truncated: false,
      };
    }),

    getCheckLogs: Effect.fn("SmithyPullRequestProvider.getCheckLogs")(function* (input) {
      const base = yield* repositoryPath("getCheckLogs", input);
      return yield* Effect.forEach(
        input.checks,
        (check): Effect.Effect<ProviderCheckLog, PullRequestProviderError> => {
          const jobRunId = Json.jobRunIdOf(check.nativeId);
          if (jobRunId === null)
            return Effect.succeed({
              name: check.name,
              url: check.url,
              log: null,
              truncated: false,
              detail:
                "This status came from outside Smithy CI, which holds no log for it. Open its url.",
            });
          const job = `${base}/jobs/${encodeURIComponent(jobRunId)}`;
          return Effect.gen(function* () {
            const { job: run } = yield* read("getCheckLogs", input, { path: job }, Json.SmithyJob);
            const bytes = run.logBytes ?? 0;
            const offset = Math.max(0, bytes - LOG_TAIL_BYTES);
            const read_ = yield* read(
              "getCheckLogs",
              input,
              { path: `${job}/log`, query: { offset, maxBytes: LOG_TAIL_BYTES } },
              Json.SmithyJobLog,
            );
            const text = Json.isYes(read_.finished)
              ? (read_.text ?? "")
              : (read_.chunkList ?? []).map((chunk) => chunk.text ?? "").join("") ||
                (read_.text ?? "");
            const tail = tailLogLines(text.replace(ANSI, ""), input.tailLines);
            return {
              name: check.name,
              url: check.url,
              log: tail.log,
              truncated: tail.truncated || offset > 0,
              detail: null,
            };
          }).pipe(
            Effect.catchIf(ownFailure, (error) =>
              Effect.succeed({
                name: check.name,
                url: check.url,
                log: null,
                truncated: false,
                detail: error.detail,
              }),
            ),
          );
        },
        { concurrency: 4 },
      );
    }),

    rerunChecks: Effect.fn("SmithyPullRequestProvider.rerunChecks")(function* (input) {
      const base = yield* repositoryPath("rerunChecks", input);
      return yield* Effect.forEach(
        input.checks,
        (check): Effect.Effect<ProviderCheckRerun, PullRequestProviderError> => {
          const jobRunId = Json.jobRunIdOf(check.nativeId);
          if (jobRunId === null)
            return Effect.succeed({
              name: check.name,
              rerun: false,
              detail: "This status came from outside Smithy CI, so it cannot be re-run here.",
            });
          return send("rerunChecks", input, {
            method: "POST",
            path: `${base}/jobs/${encodeURIComponent(jobRunId)}/retry`,
            body: {},
          }).pipe(
            Effect.as<ProviderCheckRerun>({ name: check.name, rerun: true, detail: null }),
            Effect.catchIf(ownFailure, (error) =>
              Effect.succeed({ name: check.name, rerun: false, detail: error.detail }),
            ),
          );
        },
        { concurrency: 2 },
      );
    }),

    runAction: Effect.fn("SmithyPullRequestProvider.runAction")(function* (input) {
      const path = yield* mergeRequestPath(input.action, input);
      switch (input.action) {
        case "merge": {
          const detail = yield* readDetail("merge", input);
          if (detail.mergeRequest.statusId === "GmrMerged") return;
          yield* send("merge", input, {
            method: "POST",
            path: `${path}/merge`,
            body: {
              mergeMethodEnumId: Json.MERGE_METHOD_ENUM[input.mergeMethod ?? "merge"],
              ...(input.expectedHeadSha === undefined
                ? {}
                : { expectedHeadCommitId: input.expectedHeadSha }),
            },
          });
          return;
        }
        case "ready":
          yield* send("ready", input, { method: "PATCH", path, body: { draft: false } });
          return;
        case "close":
        case "reopen":
          yield* send(input.action, input, {
            method: "POST",
            path: `${path}/${input.action}`,
            body: {},
          });
          return;
        default:
          return yield* failure(input.action, `Smithy cannot ${input.action} from MR Code.`);
      }
    }),

    updateChangeRequest: Effect.fn("SmithyPullRequestProvider.updateChangeRequest")(
      function* (input) {
        const path = yield* mergeRequestPath("updateChangeRequest", input);
        yield* send("updateChangeRequest", input, {
          method: "PATCH",
          path,
          body: {
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.body === undefined ? {} : { description: input.body }),
          },
        });
      },
    ),

    // A thread with no path is on the merge request as a whole.
    comment: Effect.fn("SmithyPullRequestProvider.comment")(function* (input) {
      const path = yield* mergeRequestPath("comment", input);
      yield* send("comment", input, {
        method: "POST",
        path: `${path}/threads`,
        body: { body: input.body },
      });
    }),

    submitReview: Effect.fn("SmithyPullRequestProvider.submitReview")(function* (input) {
      const path = yield* mergeRequestPath("submitReview", input);
      const detail = yield* readDetail("submitReview", input);
      const head = detail.mergeRequest.headCommitId ?? null;
      if (input.expectedHeadSha !== undefined && head !== null && head !== input.expectedHeadSha)
        return yield* failure(
          "submitReview",
          "The merge request has a new head since it was read. Reload it and review again.",
        );
      // Line comments go first, so a verdict never lands without the comments it was given with.
      yield* Effect.forEach(
        input.comments,
        (comment) =>
          send("submitReview", input, {
            method: "POST",
            path: `${path}/threads`,
            body: Json.toReviewComment(comment, head),
          }),
        { concurrency: 1, discard: true },
      );
      if (input.verdict === "comment" && input.body.trim() === "" && input.comments.length > 0)
        return;
      yield* send("submitReview", input, {
        method: "POST",
        path: `${path}/reviews`,
        body: {
          decision:
            input.verdict === "approve"
              ? "approve"
              : input.verdict === "request-changes"
                ? "request_changes"
                : "comment",
          ...(input.body.trim() === "" ? {} : { note: input.body }),
        },
      });
    }),

    listReviewerCandidates: () => Effect.succeed({ candidates: [], truncated: false }),

    setReviewerRequest: Effect.fn("SmithyPullRequestProvider.setReviewerRequest")(
      function* (input) {
        const path = yield* mergeRequestPath("setReviewerRequest", input);
        const userIds = input.reviewers.map((reviewer) => reviewer.id);
        yield* send("setReviewerRequest", input, {
          method: "PUT",
          path: `${path}/reviewers`,
          body: input.requested ? { addUserIdList: userIds } : { removeUserIdList: userIds },
        });
      },
    ),

    replyToThread: Effect.fn("SmithyPullRequestProvider.replyToThread")(function* (input) {
      const path = yield* mergeRequestPath("replyToThread", input);
      yield* send("replyToThread", input, {
        method: "POST",
        path: `${path}/threads`,
        body: { body: input.body, threadId: input.threadId },
      });
    }),

    setReaction: () =>
      Effect.fail(failure("setReaction", "Smithy merge requests have no reactions.")),

    setThreadResolution: Effect.fn("SmithyPullRequestProvider.setThreadResolution")(
      function* (input) {
        const path = yield* mergeRequestPath("setThreadResolution", input);
        yield* send("setThreadResolution", input, {
          method: "POST",
          path: `${path}/threads/${encodeURIComponent(input.threadId)}/resolve`,
          body: { resolved: input.resolved },
        });
      },
    ),
  };
  return provider;
});
