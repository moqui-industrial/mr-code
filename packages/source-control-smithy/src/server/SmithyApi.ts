import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as Smithy from "../shared/definition.ts";
import * as Credentials from "./SmithyCredentials.ts";
import * as Json from "./smithyJson.ts";

const NO_REDIRECT: RequestInit = { redirect: "manual" };
const TIMEOUT = Duration.seconds(30);
const REPOSITORY_TTL = Duration.minutes(10);
const REST = "/rest/s1/moqui";

export const SmithyApiFailure = Schema.Literals([
  "missing-tool",
  "unauthenticated",
  "forbidden",
  "rate-limited",
  "not-found",
  "failed",
]);

export class SmithyApiError extends Schema.TaggedError<SmithyApiError>()("SmithyApiError", {
  host: Schema.String,
  operation: Schema.String,
  status: Schema.NullOr(Schema.Int),
  reason: SmithyApiFailure,
  detail: Schema.String,
  retryAt: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Smithy ${this.operation} failed on ${this.host}: ${this.detail}`;
  }
}

export interface SmithyApiRequest {
  readonly host: string;
  readonly operation: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Below `/rest/s1/moqui`, starting with `/`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly body?: unknown;
}

export interface SmithyRepositoryRef {
  readonly host: string;
  /** The repository's path (`group/repo`) or id. */
  readonly repository: string;
}

export class SmithyApi extends Context.Service<
  SmithyApi,
  {
    readonly request: (input: SmithyApiRequest) => Effect.Effect<string, SmithyApiError>;
    /** The repository a path names, with its id, which every `git/{repositoryId}` path takes. */
    readonly repository: (
      operation: string,
      input: SmithyRepositoryRef,
    ) => Effect.Effect<Json.SmithyRepository, SmithyApiError>;
    /** The username the host's credential signs in as; none when it signs in as no one. */
    readonly viewer: (host: string) => Effect.Effect<string | null, SmithyApiError>;
  }
>()("@t3tools/source-control-smithy/server/SmithyApi") {}

/** Moqui's error answer: `{"errorCode": 404, "errors": "..."}`. */
const decodeProblem = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      errors: Schema.optional(
        Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
      ),
      message: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
);

const MAX_PROBLEM_TEXT = 300;

/** The text of an error answer, one line and bounded, for the reader. */
export function problemText(text: string): string | undefined {
  const problem = Option.getOrUndefined(decodeProblem(text));
  const errors = problem?.errors;
  const raw: string | undefined =
    typeof errors === "string"
      ? errors
      : errors
        ? errors.join("; ")
        : (problem?.message ?? undefined);
  const line = raw?.replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > MAX_PROBLEM_TEXT ? `${line.slice(0, MAX_PROBLEM_TEXT)}…` : line;
}

/**
 * Moqui answers a missing record, and one the caller may not view, with an error whose text says
 * so; the status may be 400 or 500, as the service recorded it.
 */
export function reasonFor(status: number, detail: string | undefined) {
  if (status === 401) return "unauthenticated" as const;
  if (status === 403) return "forbidden" as const;
  if (status === 429) return "rate-limited" as const;
  if (status === 404) return "not-found" as const;
  if (detail !== undefined && /\bnot found\b|^No merge request\b|\bnot there\b/iu.test(detail))
    return "not-found" as const;
  if (detail !== undefined && /must be logged in|not authorized|no user/iu.test(detail))
    return "unauthenticated" as const;
  return "failed" as const;
}

const queryString = (query: SmithyApiRequest["query"]) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {}))
    if (value !== undefined) params.set(key, String(value));
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
};

/** @public */
export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const credentials = yield* Credentials.SmithyCredentials;

  const request = Effect.fn("SmithyApi.request")(function* (input: SmithyApiRequest) {
    const fail = (
      fields: Pick<SmithyApiError, "status" | "reason" | "detail"> & {
        readonly cause?: unknown;
        readonly retryAt?: number | undefined;
      },
    ) =>
      new SmithyApiError({
        host: input.host,
        operation: input.operation,
        status: fields.status,
        reason: fields.reason,
        detail: fields.detail,
        ...(fields.retryAt === undefined ? {} : { retryAt: fields.retryAt }),
        ...(fields.cause === undefined ? {} : { cause: fields.cause }),
      });
    const method = input.method ?? "GET";
    yield* Effect.annotateCurrentSpan({
      "smithy.host": input.host,
      "smithy.operation": input.operation,
      "http.request.method": method,
    });
    const credential = yield* credentials
      .get(input.host)
      .pipe(
        Effect.mapError((cause) =>
          fail({ status: null, reason: "unauthenticated", detail: cause.message, cause }),
        ),
      );
    const url = `${Smithy.smithyOrigin(input.host)}${REST}${input.path}${queryString(input.query)}`;
    const base = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.setHeaders({ accept: "application/json", "user-agent": "mr-code" }),
    );
    const authorized = Option.isSome(credential)
      ? base.pipe(HttpClientRequest.bearerToken(Redacted.value(credential.value.token)))
      : base;
    const reply = yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          input.body === undefined
            ? authorized
            : authorized.pipe(HttpClientRequest.bodyJsonUnsafe(input.body)),
        )
        .pipe(
          // Client spans expose query strings carrying branch names.
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          // fetch would carry the bearer token to any redirect target.
          Effect.provideService(FetchHttpClient.RequestInit, NO_REDIRECT),
        );
      return { status: response.status, headers: response.headers, text: yield* response.text };
    }).pipe(
      Effect.timeout(TIMEOUT),
      Effect.mapError((cause) =>
        fail({ status: null, reason: "failed", detail: "Could not reach Smithy.", cause }),
      ),
    );
    yield* Effect.annotateCurrentSpan({ "http.response.status_code": reply.status });
    if (reply.status >= 200 && reply.status < 300) return reply.text;
    const detail = problemText(reply.text);
    const seconds = Number(reply.headers["retry-after"]);
    return yield* fail({
      status: reply.status,
      reason:
        reply.status >= 300 && reply.status < 400 ? "failed" : reasonFor(reply.status, detail),
      detail:
        detail ??
        (reply.status >= 300 && reply.status < 400
          ? `Smithy redirected the request (HTTP ${reply.status}); check ${Smithy.SMITHY_HOSTS_ENV}.`
          : Option.isNone(credential) && reply.status === 401
            ? `Smithy needs a credential: set ${Smithy.SMITHY_TOKEN_ENV} or ~/.config/mr-code/smithy.json.`
            : `Smithy answered HTTP ${reply.status}.`),
      retryAt:
        reply.status === 429 && Number.isFinite(seconds)
          ? (yield* Clock.currentTimeMillis) + seconds * 1_000
          : undefined,
    });
  });

  const decode =
    <S extends Schema.Codec<unknown, unknown, never, never>>(
      host: string,
      operation: string,
      schema: S,
    ) =>
    (raw: string) =>
      Schema.decodeEffect(Schema.fromJsonString(schema))(raw).pipe(
        Effect.mapError(
          (cause) =>
            new SmithyApiError({
              host,
              operation,
              status: null,
              reason: "failed",
              detail: "Smithy returned an unreadable response.",
              cause,
            }),
        ),
      );

  const lookupRepository = (key: string) => {
    const [host = "", repository = ""] = key.split("\u0000");
    const operation = "resolveRepository";
    // A one-segment path is the repository's id; any longer one is looked up by its clone URL.
    if (!repository.includes("/"))
      return request({
        host,
        operation,
        path: `/git/${encodeURIComponent(repository)}`,
      }).pipe(
        Effect.flatMap(decode(host, operation, Json.SmithyRepositoryAnswer)),
        Effect.map((answer) => answer.repository),
      );
    return request({
      host,
      operation,
      path: "/hosting/repository",
      query: { url: Smithy.smithyCloneUrl(host, repository) },
    }).pipe(
      Effect.flatMap(decode(host, operation, Json.SmithyResolvedRepository)),
      Effect.flatMap((answer) =>
        Json.isYes(answer.found) && answer.repository
          ? Effect.succeed(answer.repository)
          : Effect.fail(
              new SmithyApiError({
                host,
                operation,
                status: 404,
                reason: "not-found",
                detail: `Smithy has no repository ${repository} that this credential may view.`,
              }),
            ),
      ),
    );
  };

  const repositories = yield* Cache.makeWith(lookupRepository, {
    capacity: 64,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? REPOSITORY_TTL : Duration.zero),
  });

  return SmithyApi.of({
    request,
    repository: Effect.fn("SmithyApi.repository")(function* (operation, input) {
      const key = `${input.host.toLowerCase()}\u0000${input.repository.replace(/^\/+|\/+$/gu, "")}`;
      return yield* Cache.get(repositories, key).pipe(
        Effect.mapError(
          (error) =>
            new SmithyApiError({
              host: error.host,
              operation,
              status: error.status,
              reason: error.reason,
              detail: error.detail,
              ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
              cause: error,
            }),
        ),
      );
    }),
    viewer: Effect.fn("SmithyApi.viewer")(function* (host) {
      const offer = yield* request({ host, operation: "getViewer", path: "/hosting/offer" }).pipe(
        Effect.flatMap(decode(host, "getViewer", Json.SmithyOffer)),
      );
      const user = offer.offer.user;
      return Json.isYes(user?.signedIn) && user?.username ? user.username : null;
    }),
  });
});

export const layer = Layer.effect(SmithyApi, make);
