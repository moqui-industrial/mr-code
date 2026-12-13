import { SourceControlProviderError, type ChangeRequest } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  providerAuth,
  type SourceControlApiDiscoverySpec,
} from "@t3tools/source-control-core/server/discovery";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as Smithy from "../shared/definition.ts";
import * as SmithyApi from "./SmithyApi.ts";
import * as Json from "./smithyJson.ts";

const KIND = Smithy.definition.kind;
const LABEL = "Smithy";
const INSTALL_HINT = `Name your Smithy hosts in ${Smithy.SMITHY_HOSTS_ENV} and give the server an access token (key scope git) in ${Smithy.SMITHY_TOKEN_ENV} or ~/.config/mr-code/smithy.json.`;
/** One page of `find#MergeRequests`; the server's own cap. */
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/** The first named host answers for the server; others are read as their remotes name them. */
export const makeDiscovery = Effect.gen(function* () {
  const api = yield* SmithyApi.SmithyApi;
  const environment = yield* HostProcess.Environment;

  const probeAuth = Effect.gen(function* () {
    const host = Smithy.smithyHosts(environment)[0]?.hostname;
    if (host === undefined)
      return providerAuth({
        status: "unknown",
        detail: `No Smithy host is named in ${Smithy.SMITHY_HOSTS_ENV}; HTTPS remotes at /git/<path>.git are still read.`,
      });
    const viewer = yield* Effect.result(api.viewer(host));
    if (Result.isSuccess(viewer))
      return viewer.success === null
        ? providerAuth({
            status: "unauthenticated",
            host,
            detail: `Smithy took no credential for ${host}. ${INSTALL_HINT}`,
          })
        : providerAuth({ status: "authenticated", host, account: viewer.success });
    return providerAuth({
      status: viewer.failure.reason === "unauthenticated" ? "unauthenticated" : "unknown",
      host,
      detail: viewer.failure.detail,
    });
  });

  return {
    type: "api",
    kind: KIND,
    label: LABEL,
    installHint: INSTALL_HINT,
    probeAuth,
  } satisfies SourceControlApiDiscoverySpec;
});

interface Target {
  readonly host: string;
  readonly repository: string;
}

export const make = Effect.gen(function* () {
  const api = yield* SmithyApi.SmithyApi;
  const host = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;

  const error = (operation: string, cwd: string, detail: string, cause?: unknown) =>
    new SourceControlProviderError({
      provider: KIND,
      operation,
      cwd,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    cwd: string,
    request: Omit<SmithyApi.SmithyApiRequest, "operation">,
    schema: S,
  ) =>
    api.request({ ...request, operation }).pipe(
      Effect.mapError((cause) => error(operation, cwd, cause.detail, cause)),
      Effect.flatMap((raw) =>
        Schema.decodeEffect(Schema.fromJsonString(schema))(raw).pipe(
          Effect.mapError((cause) =>
            error(operation, cwd, "Smithy returned an unreadable response.", cause),
          ),
        ),
      ),
    );

  const resolveTarget = Effect.fn("SmithySourceControlProvider.resolveTarget")(function* (
    operation: string,
    input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly repository?: string;
      readonly host?: string;
    },
  ) {
    const named =
      input.repository === undefined ? null : Smithy.parseSmithyRemote(input.repository);
    if (named) return { host: named.host, repository: named.repository } satisfies Target;
    const remoteUrl =
      input.context?.remoteUrl ??
      (yield* host.git.resolvePrimaryRemoteName(input.cwd).pipe(
        Effect.flatMap((remote) => host.git.readConfigValue(input.cwd, `remote.${remote}.url`)),
        Effect.mapError((cause) =>
          error(operation, input.cwd, "Could not read the Smithy remote.", cause),
        ),
      ));
    const remote = remoteUrl ? Smithy.parseSmithyRemote(remoteUrl) : null;
    if (input.repository !== undefined) {
      const repository = Smithy.smithyRepositoryPath(input.repository);
      const onHost = input.host ?? remote?.host;
      if (repository !== null && onHost !== undefined)
        return { host: onHost, repository } satisfies Target;
      return yield* error(
        operation,
        input.cwd,
        "A Smithy repository is named group/repo or by its clone URL.",
      );
    }
    if (remote) return { host: remote.host, repository: remote.repository } satisfies Target;
    return yield* error(operation, input.cwd, "No Smithy repository remote was found.");
  });

  const repositoryOf = (operation: string, cwd: string, target: Target) =>
    api
      .repository(operation, target)
      .pipe(Effect.mapError((cause) => error(operation, cwd, cause.detail, cause)));

  const toChangeRequest = (target: Target, row: Json.SmithyMergeRequestRow): ChangeRequest => {
    const own = Json.ownHead(row);
    const updatedAt = Json.iso(row.lastUpdatedDate) ?? Json.iso(row.createdDate);
    const mapped = Json.toChangeRequest(row, target);
    return {
      provider: KIND,
      number: row.mergeRequestNum,
      title: row.title,
      url: mapped.url,
      baseRefName: mapped.baseBranch,
      headRefName: mapped.headBranch,
      ...(row.headCommitId ? { headSha: row.headCommitId } : {}),
      state: mapped.state,
      ...(mapped.isDraft ? { isDraft: true } : {}),
      updatedAt: updatedAt === null ? Option.none() : Option.some(DateTime.makeUnsafe(updatedAt)),
      isCrossRepository: own,
      headRepositoryNameWithOwner: own ? null : target.repository,
      headRepositoryOwnerLogin: own ? null : (target.repository.split("/")[0] ?? null),
    };
  };

  const getMergeRequest = Effect.fn("SmithySourceControlProvider.getMergeRequest")(
    function* (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly reference: string;
    }) {
      const link = Smithy.parseMergeRequestUrl(input.reference.trim());
      const target: Target = link
        ? { host: link.host, repository: link.repository }
        : yield* resolveTarget("getChangeRequest", input);
      const number = link
        ? link.number
        : Number(/^[#!]?([1-9]\d*)$/u.exec(input.reference.trim())?.[1]);
      if (!Number.isSafeInteger(number) || number < 1)
        return yield* error(
          "getChangeRequest",
          input.cwd,
          "A Smithy merge request is a number, !number, or its page URL.",
        );
      const repository = yield* repositoryOf("getChangeRequest", input.cwd, target);
      const detail = yield* read(
        "getChangeRequest",
        input.cwd,
        {
          host: target.host,
          path: `/git/${encodeURIComponent(repository.repositoryId)}/mergeRequests/${number}`,
        },
        Json.SmithyMergeRequestDetail,
      );
      return toChangeRequest(target, { ...detail.mergeRequest, checkState: detail.checkState });
    },
  );

  return SourceControlProvider.SourceControlProvider.of({
    kind: KIND,
    repositoryNameFromRemoteUrl: (url) => Smithy.parseSmithyRemote(url)?.repository ?? null,
    getChangeRequest: getMergeRequest,
    listChangeRequests: Effect.fn("SmithySourceControlProvider.listChangeRequests")(
      function* (input) {
        const target = yield* resolveTarget("listChangeRequests", input);
        const repository = yield* repositoryOf("listChangeRequests", input.cwd, target);
        const branch = SourceControlProvider.sourceBranch(input);
        const limit = input.limit ?? 20;
        const found: Array<ChangeRequest> = [];
        // The REST filters by target and title, not source, so rows are matched here.
        for (let page = 0; page < MAX_PAGES && found.length < limit; page++) {
          const listed = yield* read(
            "listChangeRequests",
            input.cwd,
            {
              host: target.host,
              path: `/git/${encodeURIComponent(repository.repositoryId)}/mergeRequests`,
              query: {
                filter: input.state === "open" ? "open" : "all",
                ...(input.state === "merged"
                  ? { statusId: "GmrMerged" }
                  : input.state === "closed"
                    ? { statusId: "GmrClosed" }
                    : {}),
                pageIndex: page,
                pageSize: PAGE_SIZE,
              },
            },
            Json.SmithyMergeRequestList,
          );
          for (const row of listed.mergeRequestList)
            if (row.sourceRef === branch && !Json.ownHead(row))
              found.push(toChangeRequest(target, row));
          if (listed.mergeRequestList.length < PAGE_SIZE) break;
        }
        return found.slice(0, limit);
      },
    ),
    createChangeRequest: Effect.fn("SmithySourceControlProvider.createChangeRequest")(
      function* (input) {
        const target = yield* resolveTarget("createChangeRequest", {
          ...input,
          ...(input.target?.repository ? { repository: input.target.repository } : {}),
        });
        const source = SourceControlProvider.sourceControlRefFromInput(input);
        if (
          source?.repository &&
          Smithy.smithyRepositoryPath(source.repository)?.toLowerCase() !==
            target.repository.toLowerCase()
        )
          return yield* error(
            "createChangeRequest",
            input.cwd,
            "MR Code opens Smithy merge requests from a branch of the same repository. Push the branch there first.",
          );
        const repository = yield* repositoryOf("createChangeRequest", input.cwd, target);
        const body = yield* fileSystem
          .readFileString(input.bodyFile)
          .pipe(
            Effect.mapError((cause) =>
              error(
                "createChangeRequest",
                input.cwd,
                "Could not read the merge request description.",
                cause,
              ),
            ),
          );
        yield* api
          .request({
            host: target.host,
            operation: "createChangeRequest",
            method: "POST",
            path: `/git/${encodeURIComponent(repository.repositoryId)}/mergeRequests`,
            body: {
              title: input.title,
              sourceRef: SourceControlProvider.sourceBranch(input),
              targetRef: input.target?.refName ?? input.baseRefName,
              ...(body.trim().length === 0 ? {} : { description: body }),
              ...(input.draft === true ? { draft: true } : {}),
            },
          })
          .pipe(
            Effect.mapError((cause) =>
              error("createChangeRequest", input.cwd, cause.detail, cause),
            ),
          );
      },
    ),
    createsDraftChangeRequests: true,
    getRepositoryCloneUrls: Effect.fn("SmithySourceControlProvider.getRepositoryCloneUrls")(
      function* (input) {
        const target = yield* resolveTarget("getRepositoryCloneUrls", input);
        const repository = yield* repositoryOf("getRepositoryCloneUrls", input.cwd, target);
        const path = repository.repositoryPath || target.repository;
        const url = repository.cloneUrls?.httpsUrl || Smithy.smithyCloneUrl(target.host, path);
        return { nameWithOwner: path, url, sshUrl: repository.cloneUrls?.sshUrl || url };
      },
    ),
    createRepository: Effect.fn("SmithySourceControlProvider.createRepository")(function* (input) {
      return yield* error(
        "createRepository",
        input.cwd,
        "Create Smithy repositories on the Smithy server; MR Code cannot create them yet.",
      );
    }),
    getDefaultBranch: Effect.fn("SmithySourceControlProvider.getDefaultBranch")(function* (input) {
      const target = yield* resolveTarget("getDefaultBranch", input);
      const repository = yield* repositoryOf("getDefaultBranch", input.cwd, target);
      return repository.defaultBranch ?? null;
    }),
    // Every merge request's head is at `refs/merge-requests/<n>/head`, from a fork or pushed for
    // review too; one of a branch of the repository is checked out as that branch.
    checkoutChangeRequest: Effect.fn("SmithySourceControlProvider.checkoutChangeRequest")(
      function* (input) {
        const mergeRequest = yield* getMergeRequest(input);
        const target = yield* resolveTarget("checkoutChangeRequest", input).pipe(
          Effect.orElseSucceed(() => null),
        );
        const git = host.git;
        const operation = "SmithySourceControlProvider.checkoutChangeRequest";
        yield* Effect.gen(function* () {
          const linkTarget = Smithy.parseMergeRequestUrl(mergeRequest.url);
          const sameRepository =
            input.context !== undefined &&
            target !== null &&
            linkTarget !== null &&
            target.repository.toLowerCase() === linkTarget.repository.toLowerCase();
          const remoteName = sameRepository
            ? input.context!.remoteName
            : yield* git.ensureRemote({
                cwd: input.cwd,
                preferredName: "smithy",
                url: Smithy.smithyCloneUrl(
                  linkTarget?.host ?? target?.host ?? "",
                  linkTarget?.repository ?? target?.repository ?? "",
                ),
              });
          const branches = yield* git.listLocalBranchNames(input.cwd);
          if (!mergeRequest.isCrossRepository) {
            const localBranch = mergeRequest.headRefName;
            const remoteBranch = { cwd: input.cwd, remoteName, remoteBranch: localBranch };
            if (input.force !== true && !branches.includes(localBranch))
              yield* git.fetchRemoteBranch({ ...remoteBranch, localBranch });
            else yield* git.fetchRemoteTrackingBranch(remoteBranch);
            if (input.force === true)
              yield* git.execute({
                operation,
                cwd: input.cwd,
                args: [
                  "checkout",
                  "--no-track",
                  "-B",
                  localBranch,
                  `refs/remotes/${remoteName}/${localBranch}`,
                  "--",
                ],
              });
            yield* git.setBranchUpstream({ ...remoteBranch, branch: localBranch });
            yield* Effect.scoped(git.switchRef({ cwd: input.cwd, refName: localBranch }));
            return;
          }
          const localBranch = `mr-${mergeRequest.number}`;
          const tracking = `refs/remotes/${remoteName}/merge-requests/${mergeRequest.number}`;
          yield* git.execute({
            operation,
            cwd: input.cwd,
            args: [
              "fetch",
              "--no-tags",
              remoteName,
              `+${Smithy.definition.changeRequestHeadRef(mergeRequest.number)}:${tracking}`,
            ],
          });
          if (branches.includes(localBranch) && input.force !== true)
            return yield* error(
              "checkoutChangeRequest",
              input.cwd,
              `Local branch ${localBranch} already exists. Rename it, or check out with force to replace it.`,
            );
          yield* git.execute({
            operation,
            cwd: input.cwd,
            args: ["checkout", "--no-track", "-B", localBranch, tracking, "--"],
          });
        }).pipe(
          Effect.mapError((cause) =>
            cause._tag === "SourceControlProviderError"
              ? cause
              : error(
                  "checkoutChangeRequest",
                  input.cwd,
                  "Could not check out the Smithy merge request.",
                  cause,
                ),
          ),
        );
      },
    ),
  });
});
