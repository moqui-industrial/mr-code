import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { recognizeRemoteWith } from "@t3tools/source-control-core/shared/definition";

import {
  definition,
  parseMergeRequestUrl,
  parseSmithyRemote,
  smithyHosts,
  smithyMergeRequestUrl,
} from "./definition.ts";

const NAMED = { MR_CODE_SMITHY_HOSTS: "mr.example.com/code, smithy.lan:8443" };

describe("Smithy hosts", () => {
  it("reads named hosts with their origin and pages base", () => {
    expect(smithyHosts(NAMED)).toEqual([
      { hostname: "mr.example.com", origin: "https://mr.example.com", pagesBase: "/code" },
      { hostname: "smithy.lan", origin: "https://smithy.lan:8443", pagesBase: "" },
    ]);
    expect(smithyHosts({ MR_CODE_SMITHY_HOSTS: "http://10.0.0.5:8080, ftp://x, " })).toEqual([
      { hostname: "10.0.0.5", origin: "http://10.0.0.5:8080", pagesBase: "" },
    ]);
  });
});

describe("Smithy remotes", () => {
  it("reads the HTTPS clone path on any host", () => {
    expect(parseSmithyRemote("https://git.example.org/git/moqui/mr-moqui.git", {})).toEqual({
      host: "git.example.org",
      origin: "https://git.example.org",
      repository: "moqui/mr-moqui",
    });
    expect(parseSmithyRemote("https://me@git.example.org:8443/git/a/b/c", {})).toMatchObject({
      origin: "https://git.example.org:8443",
      repository: "a/b/c",
    });
  });

  it("leaves other forges' and one-segment /git/ paths alone unless the host is named", () => {
    for (const url of [
      "https://github.com/git/git.git",
      "https://gitlab.example.com/git/team/repo.git",
      "https://example.org/git/only.git",
      "https://example.org/team/repo.git",
    ])
      expect(parseSmithyRemote(url, {}), url).toBeNull();
    expect(
      parseSmithyRemote("https://git.example.org/git/a/b.git", { MR_CODE_SMITHY_DETECT: "off" }),
    ).toBeNull();
    expect(parseSmithyRemote("https://mr.example.com/git/REPO_1.git", NAMED)?.repository).toBe(
      "REPO_1",
    );
  });

  it("reads SSH and page-URL remotes of named hosts", () => {
    expect(parseSmithyRemote("michael@mr.example.com:moqui/mr-moqui.git", NAMED)).toEqual({
      host: "mr.example.com",
      origin: "https://mr.example.com",
      repository: "moqui/mr-moqui",
    });
    expect(
      parseSmithyRemote("ssh://michael@smithy.lan:2222/moqui/mr-moqui.git", NAMED)?.repository,
    ).toBe("moqui/mr-moqui");
    expect(parseSmithyRemote("https://mr.example.com/moqui/mr-moqui", NAMED)?.repository).toBe(
      "moqui/mr-moqui",
    );
    expect(parseSmithyRemote("git@elsewhere.example:moqui/mr-moqui.git", NAMED)).toBeNull();
  });

  it("is recognized as Smithy at the remote's origin", () => {
    expect(recognizeRemoteWith(definition, "https://git.example.org/git/a/b.git")).toEqual({
      kind: "smithy",
      name: "Smithy",
      baseUrl: "https://git.example.org",
    });
    expect(recognizeRemoteWith(definition, "https://git.example.org/a/b.git")).toBeNull();
  });

  it("keys a clone URL by the repository path, without the /git/ mount", () => {
    expect(definition.repositoryKeyFromRemote?.("git.example.org/git/moqui/mr-moqui.git")).toBe(
      "git.example.org/moqui/mr-moqui",
    );
    expect(definition.repositoryKeyFromRemote?.("github.com/git/git.git")).toBeNull();
    expect(definition.repositoryKeyFromRemote?.("git.example.org/team/repo")).toBeNull();
  });
});

describe("Smithy merge request URLs", () => {
  const previous = process.env.MR_CODE_SMITHY_HOSTS;
  beforeEach(() => {
    process.env.MR_CODE_SMITHY_HOSTS = NAMED.MR_CODE_SMITHY_HOSTS;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.MR_CODE_SMITHY_HOSTS;
    else process.env.MR_CODE_SMITHY_HOSTS = previous;
  });

  it("builds and parses pages below a named host's pages base", () => {
    const url = smithyMergeRequestUrl("mr.example.com", "moqui/mr-moqui", 12);
    expect(url).toBe("https://mr.example.com/code/moqui/mr-moqui/-/merge-requests/12");
    expect(parseMergeRequestUrl(`${url}/diffs?view=1`)).toEqual({
      host: "mr.example.com",
      repository: "moqui/mr-moqui",
      number: 12,
      repositoryUrl: "https://mr.example.com/code/moqui/mr-moqui",
    });
    expect(
      definition.changeRequestUrl({
        host: "mr.example.com",
        repository: "moqui/mr-moqui",
        number: 12,
      }),
    ).toBe(url);
    expect(definition.isChangeRequestReference(url)).toBe(true);
  });

  it("claims its own spelling on any host and refuses others", () => {
    expect(
      parseMergeRequestUrl("https://code.example.org/team/app/-/merge-requests/3")?.repository,
    ).toBe("team/app");
    for (const url of [
      "https://gitlab.com/team/app/-/merge_requests/3",
      "https://github.com/team/app/pull/3",
      "https://code.example.org/team/app/-/merge-requests/0",
      "https://code.example.org/-/merge-requests/3",
      "not a url",
    ])
      expect(parseMergeRequestUrl(url), url).toBeNull();
  });

  it("reads commits and repository pages only on named or known hosts", () => {
    const sha = "a".repeat(40);
    const commit = new URL(`https://mr.example.com/code/moqui/mr-moqui/-/commit/${sha}`);
    expect(definition.parseCommitUrl?.(commit, false)).toEqual({
      host: "mr.example.com",
      repository: "moqui/mr-moqui",
      sha,
    });
    expect(
      definition.parseCommitUrl?.(new URL(`https://gitlab.com/a/b/-/commit/${sha}`), false),
    ).toBeNull();
    expect(
      definition.repositoryUrlFromPage?.(
        new URL("https://mr.example.com/code/moqui/mr-moqui/-/tree/main/src"),
        false,
      ),
    ).toBe("https://mr.example.com/git/moqui/mr-moqui.git");
    expect(
      definition.commitUrl?.({ host: "mr.example.com", repository: "moqui/mr-moqui", sha }),
    ).toBe(`https://mr.example.com/code/moqui/mr-moqui/-/commit/${sha}`);
  });

  it("checks a merge request out from its head ref", () => {
    const command = definition.checkoutCommand({
      number: 7,
      headBranch: "feature",
      repositoryUrl: "https://mr.example.com/git/moqui/mr-moqui.git",
    });
    expect(command).toBe(
      "git fetch 'https://mr.example.com/git/moqui/mr-moqui.git' refs/merge-requests/7/head && git checkout -B mr-7 FETCH_HEAD",
    );
    expect(definition.checkoutCommandArgument(command!)).toBe("7");
  });
});
