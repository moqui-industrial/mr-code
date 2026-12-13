import {
  makeProviderSettingsSchema,
  SettingsSecretValue,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { canonicalRepositoryPath } from "@t3tools/shared/git";
import {
  changeRequestUrlBelow,
  defineSourceControl,
  isChangeRequestInProjectRepository,
  isChangeRequestOnProjectHost,
  projectChangeRequestHost,
  type ParsedChangeRequestUrl,
} from "@t3tools/source-control-core/shared/definition";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { icon } from "./icon.ts";

/**
 * Smithy is MR Moqui's git hosting. It runs on any hostname, so the hosts are named in
 * `MR_CODE_SMITHY_HOSTS` (comma separated `[scheme://]host[:port][/pages]`, where `/pages` is the
 * path the merge request pages live below, such as `/code`). An HTTPS remote at Smithy's clone
 * path, `/git/<path>.git`, is recognized on any host unless `MR_CODE_SMITHY_DETECT=off`.
 */
export const SMITHY_HOSTS_ENV = "MR_CODE_SMITHY_HOSTS";
export const SMITHY_TOKEN_ENV = "MR_CODE_SMITHY_TOKEN";
export const SMITHY_DETECT_ENV = "MR_CODE_SMITHY_DETECT";

const KIND = SourceControlProviderKind.make("smithy");

export interface SmithyHost {
  /** Lower case, without the port. */
  readonly hostname: string;
  /** Scheme, host and port the REST and git are served on. */
  readonly origin: string;
  /** The path the web pages live below: empty, or `/code`. */
  readonly pagesBase: string;
}

type Environment = Readonly<Record<string, string | undefined>>;

/** The server's environment; a browser or mobile client has none and sees no named hosts. */
function processEnvironment(): Environment {
  const process = (globalThis as { readonly process?: { readonly env?: Environment } }).process;
  return process?.env ?? {};
}

export function smithyHosts(env: Environment = processEnvironment()): ReadonlyArray<SmithyHost> {
  const hosts: Array<SmithyHost> = [];
  for (const entry of (env[SMITHY_HOSTS_ENV] ?? "").split(",")) {
    const written = entry.trim();
    if (written === "") continue;
    const url = URL.parse(
      /^[a-z][a-z0-9+.-]*:\/\//iu.test(written) ? written : `https://${written}`,
    );
    if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) continue;
    if (url.hostname === "") continue;
    hosts.push({
      hostname: url.hostname.toLowerCase(),
      origin: url.origin.toLowerCase(),
      pagesBase: url.pathname.replace(/\/+$/u, ""),
    });
  }
  return hosts;
}

export function namedSmithyHost(
  hostname: string,
  env: Environment = processEnvironment(),
): SmithyHost | null {
  const host = hostname.trim().toLowerCase().replace(/:\d+$/u, "");
  return smithyHosts(env).find((entry) => entry.hostname === host) ?? null;
}

/** Forges other definitions own, whose `/git/...` paths are never Smithy's. */
const OTHER_FORGE_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "git.cafe",
  "staging.git.cafe",
  "source.tanstack.com",
  "dev.azure.com",
  "ssh.dev.azure.com",
]);
const OTHER_FORGE_LABELS = new Set(["github", "gitlab", "bitbucket", "forgejo", "gitea"]);

/**
 * Whether an unnamed host's `/git/<group>/<repo>.git` reads as Smithy's clone path. A one-segment
 * path is a bare repository id there, and too common elsewhere (`github.com/git/git.git`).
 */
function detectsClonePath(hostname: string, repository: string, env: Environment): boolean {
  if (/^(?:0|off|false|no)$/iu.test(env[SMITHY_DETECT_ENV]?.trim() ?? "")) return false;
  const host = hostname.toLowerCase();
  return (
    repository.includes("/") &&
    !OTHER_FORGE_HOSTS.has(host) &&
    !host.endsWith(".visualstudio.com") &&
    !host.split(".").some((label) => OTHER_FORGE_LABELS.has(label))
  );
}

/** One to eight segments of letters, digits, `.`, `_` and `-`, none starting with `.` or `-`. */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;

export function smithyRepositoryPath(path: string): string | null {
  const segments = path
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/iu, "")
    .split("/");
  return segments.length >= 1 &&
    segments.length <= 8 &&
    segments.every((segment) => SEGMENT.test(segment) && !/\.(?:git|lock)$/iu.test(segment))
    ? segments.join("/")
    : null;
}

/** `https://<host>/git/<path>.git`, the clone URL Smithy gives every repository. */
const HTTPS_CLONE_PATH = /^\/git\/(.+?)(?:\.git)?\/?$/iu;

/**
 * The host and repository path a Smithy remote names: HTTPS at `/git/<path>.git`, or at the page
 * URL on a named host, and SSH (`ssh://user@host:port/<path>.git`, `user@host:<path>.git`) on a
 * named host.
 */
export function parseSmithyRemote(
  remoteUrl: string,
  env: Environment = processEnvironment(),
): { readonly host: string; readonly origin: string; readonly repository: string } | null {
  const written = remoteUrl.trim();
  const url = /^[a-z][a-z0-9+.-]*:\/\//iu.test(written) ? URL.parse(written) : null;
  if (url !== null && (url.protocol === "https:" || url.protocol === "http:")) {
    const named = namedSmithyHost(url.hostname, env);
    const clone = HTTPS_CLONE_PATH.exec(url.pathname)?.[1];
    const cloned = clone === undefined ? null : smithyRepositoryPath(decodePath(clone));
    if (cloned !== null && (named !== null || detectsClonePath(url.hostname, cloned, env)))
      return {
        host: url.hostname.toLowerCase(),
        origin: url.origin.toLowerCase(),
        repository: cloned,
      };
    if (named === null) return null;
    const repository = smithyRepositoryPath(decodePath(url.pathname));
    return repository === null
      ? null
      : { host: named.hostname, origin: url.origin.toLowerCase(), repository };
  }
  const ssh =
    url !== null && url.protocol === "ssh:"
      ? { hostname: url.hostname, path: decodePath(url.pathname) }
      : sshScpRemote(written);
  if (ssh === null) return null;
  const named = namedSmithyHost(ssh.hostname, env);
  if (named === null) return null;
  const repository = smithyRepositoryPath(ssh.path);
  return repository === null ? null : { host: named.hostname, origin: named.origin, repository };
}

function sshScpRemote(remote: string): { hostname: string; path: string } | null {
  const match = /^(?:[^@/:\s]+@)?([^@/:\s]+):(?!\/\/)\/?(.+)$/u.exec(remote);
  return match?.[1] && match[2] ? { hostname: match[1], path: match[2] } : null;
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Where REST and git are served for `host`: the named origin, else HTTPS on the host. */
export function smithyOrigin(host: string, env: Environment = processEnvironment()): string {
  return namedSmithyHost(host, env)?.origin ?? `https://${host.toLowerCase()}`;
}

export function smithyRepositoryWebUrl(
  host: string,
  repository: string,
  env: Environment = processEnvironment(),
): string {
  const named = namedSmithyHost(host, env);
  return `${named?.origin ?? `https://${host.toLowerCase()}`}${named?.pagesBase ?? ""}/${repository}`;
}

export const smithyCloneUrl = (host: string, repository: string, env?: Environment) =>
  `${smithyOrigin(host, env)}/git/${repository}.git`;

export const smithyMergeRequestUrl = (
  host: string,
  repository: string,
  number: number,
  env?: Environment,
) => `${smithyRepositoryWebUrl(host, repository, env)}/-/merge-requests/${number}`;

/** `/<pages>/<path>/-/<section>`: Smithy puts `/-/` before every section, as GitLab does. */
function pagePath(url: URL, env: Environment) {
  const marker = url.pathname.indexOf("/-/");
  if (marker <= 0) return null;
  const named = namedSmithyHost(url.hostname, env);
  let prefix = url.pathname.slice(0, marker);
  const base = named?.pagesBase ?? "";
  if (base !== "" && prefix.toLowerCase().startsWith(`${base.toLowerCase()}/`))
    prefix = prefix.slice(base.length);
  const repository = smithyRepositoryPath(decodePath(prefix));
  return repository === null
    ? null
    : {
        named,
        repository,
        section: url.pathname.slice(marker + 3),
        repositoryUrl: `${url.origin}${base}/${repository}`,
      };
}

const MERGE_REQUEST_SECTION = /^merge-requests\/(\d+)(?:\/|$)/u;
const COMMIT_SECTION = /^commits?\/([0-9a-f]{40}|[0-9a-f]{64})\/?$/iu;
const REPOSITORY_SECTION =
  /^(?:tree|blob|commits?|compare|merge-requests|pipelines|issues)(?:\/|$)/u;
const CHECKOUT_COMMAND = /^git\s+fetch\s+\S+\s+refs\/merge-requests\/(\d+)\/head\b/u;

/**
 * `/-/merge-requests/<n>` is Smithy's own spelling (GitLab writes `merge_requests`), so it is
 * claimed on any host.
 */
function parseChangeRequestUrl(url: URL, env: Environment = processEnvironment()) {
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const page = pagePath(url, env);
  const number = Number(MERGE_REQUEST_SECTION.exec(page?.section ?? "")?.[1]);
  if (page === null || !Number.isSafeInteger(number) || number < 1) return null;
  return {
    host: url.hostname.toLowerCase(),
    repository: canonicalRepositoryPath(page.repository),
    number,
    repositoryUrl: page.repositoryUrl,
    ...(url.port ? { authority: url.host.toLowerCase() } : {}),
  } satisfies ParsedChangeRequestUrl;
}

export function parseMergeRequestUrl(value: string, env?: Environment) {
  const url = URL.parse(value.trim());
  return url === null ? null : parseChangeRequestUrl(url, env);
}

/**
 * Keys drop the `/git/` clone mount and `.git`, so a project's repository is the path Smithy's
 * pages and REST name it by.
 */
function repositoryKeyFromRemote(key: string): string | null {
  const slash = key.indexOf("/");
  if (slash <= 0) return null;
  const host = key.slice(0, slash);
  const path = key.slice(slash + 1);
  const env = processEnvironment();
  const named = namedSmithyHost(host, env) !== null;
  const clone = /^git\/(.+)$/u.exec(path)?.[1];
  const cloned = clone === undefined ? null : smithyRepositoryPath(clone);
  if (cloned !== null && (named || detectsClonePath(host, cloned, env)))
    return `${host}/${cloned.toLowerCase()}`;
  if (!named) return null;
  const repository = smithyRepositoryPath(path);
  return repository === null ? null : `${host}/${repository.toLowerCase()}`;
}

export const settings = makeProviderSettingsSchema({
  token: SettingsSecretValue.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    Schema.annotateKey({
      title: "Access token",
      description: `A Smithy access token (key scope git), used before ${SMITHY_TOKEN_ENV} and ~/.config/mr-code/smithy.json, for the hosts named in ${SMITHY_HOSTS_ENV}.`,
      providerSettingsForm: { control: "password" },
    }),
  ),
});
export type SmithySettings = typeof settings.Type;

const changeRequestHeadRef = (number: number) => `refs/merge-requests/${number}/head`;

export const definition = defineSourceControl({
  kind: KIND,
  label: "Smithy",
  pickerLabel: "Smithy (MR Moqui)",
  icon,
  searchKeywords: ["moqui", "mr moqui", "merge request"],
  changeRequest: {
    shortLabel: "MR",
    shortLabelWithArticle: "an MR",
    singular: "merge request",
    plural: "merge requests",
  },
  repositoryPathHint: "group/repo",
  publicHost: null,
  publishDescription: "Your Smithy server",
  publishHost: (signedInHost) => signedInHost ?? "your Smithy server",
  newRepositoryOwner: () => null,
  defaultCloneTransport: "https",
  changeRequestUrl: ({ host, repository, number, webUrl }) =>
    !Number.isSafeInteger(number) || number < 1
      ? null
      : webUrl
        ? changeRequestUrlBelow(webUrl, `-/merge-requests/${number}`)
        : smithyMergeRequestUrl(host, repository, number),
  parseChangeRequestUrl: (url) => parseChangeRequestUrl(url),
  commitUrl: ({ host, repository, sha, webUrl }) =>
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(sha) && repository
      ? `${(webUrl || smithyRepositoryWebUrl(host, repository)).replace(/\/+$/u, "")}/-/commit/${sha.toLowerCase()}`
      : null,
  // `/-/commit/<sha>` is GitLab's spelling too, so only a named or known host claims it.
  parseCommitUrl: (url, known) => {
    const env = processEnvironment();
    if (!known && namedSmithyHost(url.hostname, env) === null) return null;
    const page = pagePath(url, env);
    const sha = COMMIT_SECTION.exec(page?.section ?? "")?.[1];
    return page === null || sha === undefined
      ? null
      : {
          host: url.hostname.toLowerCase(),
          repository: canonicalRepositoryPath(page.repository),
          sha: sha.toLowerCase(),
          ...(url.port ? { authority: url.host.toLowerCase() } : {}),
        };
  },
  repositoryUrlFromPage: (url, known) => {
    const env = processEnvironment();
    if (!known && namedSmithyHost(url.hostname, env) === null) return null;
    const page = pagePath(url, env);
    return page === null || !REPOSITORY_SECTION.test(page.section)
      ? null
      : `${url.origin}/git/${page.repository}.git`;
  },
  changeRequestUrlFromReferenceAutolink: () => null,
  changeRequestActions: new Set(["merge", "ready", "close", "reopen"] as const),
  checkoutCommand: ({ number, repositoryUrl }) =>
    repositoryUrl
      ? `git fetch '${repositoryUrl.replaceAll("'", "'\\''")}' ${changeRequestHeadRef(number)} && git checkout -B mr-${number} FETCH_HEAD`
      : null,
  authorProfileUrl: () => null,
  reviewSummaryRequired: () => false,
  checkoutCommandArgument: (input) => CHECKOUT_COMMAND.exec(input.trim())?.[1] ?? null,
  isChangeRequestReference: (url) => parseMergeRequestUrl(url) !== null,
  checkoutChangeRequestHost: () => null,
  changeRequestHeadRef,
  repositoryKeyFromRemote,
  recognizeRemote: ({ remoteUrl }) => {
    const remote = parseSmithyRemote(remoteUrl);
    return remote === null ? null : { kind: KIND, name: "Smithy", baseUrl: remote.origin };
  },
  isChangeRequestInRepository: (identity, link) =>
    isChangeRequestInProjectRepository(projectChangeRequestHost(identity, KIND), identity, link),
  canReadChangeRequestOnHost: (identity, link) =>
    isChangeRequestOnProjectHost(projectChangeRequestHost(identity, KIND), identity, link),
  settings,
});
