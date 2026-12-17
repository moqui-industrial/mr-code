import {
  requireSettingsSecretLiteral,
  type SettingsSecretUnresolvedError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import { readSourceControlHostSettings } from "@t3tools/source-control-core/shared/definition";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as Smithy from "../shared/definition.ts";

const FILE_TTL = Duration.minutes(1);

export type SmithyCredentialSource = "settings" | "env" | "file";

export interface SmithyCredential {
  readonly host: string;
  readonly token: Redacted.Redacted<string>;
  readonly source: SmithyCredentialSource;
}

/**
 * `~/.config/mr-code/smithy.json`: `{"hosts": {"<host>": {"token": "<access token>"}}}`. A host
 * named here gets its own token, and counts as a Smithy host for the settings and env tokens.
 */
export const CredentialsFile = Schema.Struct({
  hosts: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({ token: Schema.optional(Schema.NullOr(Schema.String)) }),
    ),
  ),
});
export type CredentialsFile = typeof CredentialsFile.Type;
const decodeCredentialsFile = Schema.decodeUnknownOption(Schema.fromJsonString(CredentialsFile));

export function credentialsFilePath(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
) {
  const config = env.XDG_CONFIG_HOME?.trim() || `${home.replace(/\/+$/u, "")}/.config`;
  return `${config}/mr-code/smithy.json`;
}

/** The tokens of a credentials file by lower-case hostname; an unreadable file holds none. */
export function fileTokens(text: string | null): ReadonlyMap<string, string> {
  const parsed = text === null ? Option.none() : decodeCredentialsFile(text);
  const tokens = new Map<string, string>();
  if (Option.isNone(parsed)) return tokens;
  for (const [host, entry] of Object.entries(parsed.value.hosts ?? {})) {
    const token = entry.token?.trim();
    if (token) tokens.set(normalizeHost(host).replace(/:\d+$/u, ""), token);
  }
  return tokens;
}

/**
 * The settings token and MR_CODE_SMITHY_TOKEN go only to the hosts the user named, in
 * MR_CODE_SMITHY_HOSTS or the credentials file: a remote may name any host.
 */
export function pickToken(input: {
  readonly host: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly file: ReadonlyMap<string, string>;
  readonly saved: string | null;
}): { readonly token: string; readonly source: SmithyCredentialSource } | null {
  const host = normalizeHost(input.host).replace(/:\d+$/u, "");
  const named = Smithy.namedSmithyHost(host, input.env) !== null || input.file.has(host);
  if (!named) return null;
  if (input.saved) return { token: input.saved, source: "settings" };
  const fromEnv = input.env[Smithy.SMITHY_TOKEN_ENV]?.trim();
  if (fromEnv && Smithy.namedSmithyHost(host, input.env) !== null)
    return { token: fromEnv, source: "env" };
  const fromFile = input.file.get(host);
  return fromFile ? { token: fromFile, source: "file" } : null;
}

export class SmithyCredentials extends Context.Service<
  SmithyCredentials,
  {
    /** None: the host gets requests without a credential, which Smithy answers as no user. */
    readonly get: (
      host: string,
    ) => Effect.Effect<Option.Option<SmithyCredential>, SettingsSecretUnresolvedError>;
  }
>()("@t3tools/source-control-smithy/server/SmithyCredentials") {}

/** @public */
export const make = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const path = credentialsFilePath(environment, home);

  const fileCache = yield* Cache.makeWith(
    (_: "file") =>
      fileSystem.readFileString(path).pipe(
        Effect.map((text) => fileTokens(text)),
        Effect.orElseSucceed(() => fileTokens(null)),
      ),
    { capacity: 1, timeToLive: () => FILE_TTL },
  );

  const savedToken = sourceControlHost.settings.getWithSecrets(Smithy.definition.kind).pipe(
    Effect.map((settings) => ({
      token: readSourceControlHostSettings(
        Smithy.settings,
        settings.sourceControlHosts[Smithy.definition.kind],
      ).token,
      secretProviders: settings.secretProviders,
    })),
    Effect.orElseSucceed(() => ({ token: undefined, secretProviders: {} })),
    Effect.flatMap(({ token, secretProviders }) =>
      requireSettingsSecretLiteral(token, secretProviders),
    ),
    Effect.map((token) => token.trim() || null),
  );

  return SmithyCredentials.of({
    get: Effect.fn("SmithyCredentials.get")(function* (rawHost) {
      const host = normalizeHost(rawHost).replace(/:\d+$/u, "");
      const file = yield* Cache.get(fileCache, "file");
      const saved = yield* savedToken;
      const picked = pickToken({ host, env: environment, file, saved });
      return picked === null
        ? Option.none()
        : Option.some({ host, token: Redacted.make(picked.token), source: picked.source });
    }),
  });
});

export const layer = Layer.effect(SmithyCredentials, make);
