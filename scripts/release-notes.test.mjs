import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseArgs,
  authorTag,
  breakingFooter,
  groupCommits,
  mergedPullRequest,
  render,
} from "./release-notes.mjs";

const US = "\x1f";
const RS = "\x1e";

/** Build one `git log` record: subject, hash, name, email, body, parents. */
const rec = (
  subject,
  hash,
  { name = "RXTX4816", email = "44304083+RXTX4816@users.noreply.github.com", body = "", parents = "p1" } = {},
) => [subject, hash, name, email, body, parents].join(US) + RS;

/** The merge commit GitHub makes for a PR, with the PR title as its body. */
const merge = (number, title, branch = "RXTX4816/some-branch") =>
  rec(`Merge pull request #${number} from ${branch}`, "abc1234", { body: title, parents: "p1 p2" });

describe("parseArgs", () => {
  it("reads --flag value pairs", () => {
    expect(parseArgs(["--to", "v2.0.0", "--from", "v1.9.0"])).toEqual({
      to: "v2.0.0",
      from: "v1.9.0",
    });
  });
});

describe("authorTag", () => {
  it("extracts the handle from a numbered noreply address", () => {
    expect(authorTag("44304083+RXTX4816@users.noreply.github.com", "RXTX4816")).toBe("@RXTX4816");
  });
  it("extracts the handle from a plain or bot noreply address", () => {
    expect(authorTag("49699333+dependabot[bot]@users.noreply.github.com", "x")).toBe("@dependabot");
    expect(authorTag("octocat@users.noreply.github.com", "The Octocat")).toBe("@octocat");
  });
  it("falls back to the display name for a real address", () => {
    expect(authorTag("jane@example.com", "Jane Doe")).toBe("Jane Doe");
  });
});

describe("breakingFooter", () => {
  it("returns null when there is no footer", () => {
    expect(breakingFooter("just a normal body\n\nwith paragraphs")).toBeNull();
  });
  it("captures a single-line footer", () => {
    expect(breakingFooter("body text\n\nBREAKING CHANGE: the API is gone")).toBe("the API is gone");
  });
  it("captures a multi-line footer up to the next blank line", () => {
    const body = "intro\n\nBREAKING CHANGE: first line\nsecond line\n\nCloses #12";
    expect(breakingFooter(body)).toBe("first line second line");
  });
  it("accepts the BREAKING-CHANGE spelling", () => {
    expect(breakingFooter("BREAKING-CHANGE: hyphenated")).toBe("hyphenated");
  });
  it("ignores a mid-sentence mention of the phrase", () => {
    expect(
      breakingFooter("this commit teaches the script to detect BREAKING CHANGE: footers"),
    ).toBeNull();
  });
});

describe("groupCommits", () => {
  const log = [
    rec("feat(footer): add source-code link", "aaa1111"),
    rec("feat: brand new thing", "aaa2222", { name: "Jane Doe", email: "jane@example.com" }),
    rec("fix(api): stop double fetch", "bbb3333"),
    rec("fix: typo", "bbb4444"),
    rec("docs: update readme", "ccc5555"),
    rec("chore(deps): bump react", "ddd6666", {
      name: "dependabot[bot]",
      email: "49699333+dependabot[bot]@users.noreply.github.com",
    }),
    rec("build: switch bundler", "ddd7777"),
    rec("ci: cache node_modules", "eee8888"),
    rec("chore: tidy", "fff9999"),
    rec("chore(release): 1.2.0", "999aaaa"),
    rec("wip something", "000bbbb"),
  ].join("");

  it("buckets by conventional-commit type", () => {
    const { sections } = groupCommits(log);
    expect(sections.feat).toHaveLength(2);
    expect(sections.fix).toHaveLength(2);
    expect(sections.docs).toHaveLength(1);
    expect(sections.ci).toHaveLength(1);
    expect(sections.chore).toEqual(["- tidy (fff9999) by @RXTX4816"]);
  });

  it("routes chore(deps) and build into Build & Dependencies, without a scope prefix", () => {
    const { sections } = groupCommits(log);
    expect(sections.build).toEqual([
      "- bump react (ddd6666) by @dependabot",
      "- switch bundler (ddd7777) by @RXTX4816",
    ]);
  });

  it("keeps a scope prefix for non-build types and attributes the author", () => {
    const { sections } = groupCommits(log);
    expect(sections.feat).toContain("- **footer:** add source-code link (aaa1111) by @RXTX4816");
    expect(sections.feat).toContain("- brand new thing (aaa2222) by Jane Doe");
  });

  it("drops chore(release) version-bump commits", () => {
    const { sections } = groupCommits(log);
    expect(JSON.stringify(sections)).not.toContain("999aaaa");
  });

  it("puts unconventional subjects in Other", () => {
    const { sections } = groupCommits(log);
    expect(sections.other).toEqual(["- wip something (000bbbb) by @RXTX4816"]);
  });

  it("collects breaking changes from a ! header", () => {
    const { breaking } = groupCommits(rec("feat(x)!: drop node 20", "1111111"));
    expect(breaking).toEqual(["- **x:** drop node 20 (1111111) by @RXTX4816"]);
  });

  it("collects breaking changes from a body footer, using the footer text", () => {
    const { sections, breaking } = groupCommits(
      rec("fix(release): detect breaking changes", "2222222", {
        body: "some explanation\n\nBREAKING CHANGE: base 1.2.0 was mis-numbered; use ^2.0.0",
      }),
    );
    // still listed under its own type...
    expect(sections.fix).toEqual(["- **release:** detect breaking changes (2222222) by @RXTX4816"]);
    // ...and surfaced in Breaking changes with the footer's wording
    expect(breaking).toEqual([
      "- base 1.2.0 was mis-numbered; use ^2.0.0 (2222222) by @RXTX4816",
    ]);
  });
});

describe("mergedPullRequest", () => {
  const pr = (branch, body = "fix: x") =>
    mergedPullRequest({ subject: `Merge pull request #7 from ${branch}`, body });

  it("credits the branch owner, or the bot that opened the PR", () => {
    expect(pr("octocat/fix/a-b")).toEqual({ title: "fix: x", number: "#7", who: "@octocat" });
    expect(pr("RXTX4816/dependabot/npm_and_yarn/vite-8")?.who).toBe("@dependabot");
  });

  it("is null without a PR title or for another merge", () => {
    expect(pr("octocat/fix", "")).toBeNull();
    expect(mergedPullRequest({ subject: "Merge branch 'main' into x", body: "" })).toBeNull();
  });
});

describe("groupCommits with merged PRs", () => {
  const email = "me@example.com";

  it("lists a PR once, by its title, and leaves out its commits", () => {
    const { sections } = groupCommits(merge(362, "docs: explain the agents setup"), () =>
      rec("grilling", "a1", { email }) + rec("docs: init", "a2", { email }),
    );
    expect(sections).toEqual({ docs: ["- explain the agents setup (#362) by @RXTX4816"] });
  });

  it("still lists fixes and features inside a less important PR", () => {
    const { sections } = groupCommits(merge(377, "refactor(teardown): one module"), () =>
      rec("fix(teardown): show why it failed", "a1", { email }) +
      rec("refactor(teardown): move it", "a2", { email }) +
      rec("test(teardown): pin it", "a3", { email }),
    );
    expect(sections).toEqual({
      refactor: ["- **teardown:** one module (#377) by @RXTX4816"],
      fix: ["- **teardown:** show why it failed (#377) by @RXTX4816"],
    });
  });

  it("does not list follow-up fixes inside a feature PR", () => {
    const { sections } = groupCommits(merge(412, "feat: new dialog"), () =>
      rec("feat: new dialog", "a1") + rec("fix: dialog typo", "a2"),
    );
    expect(sections).toEqual({ feat: ["- new dialog (#412) by @RXTX4816"] });
  });

  it("keeps a breaking change from any commit, and lists it once", () => {
    const { breaking } = groupCommits(merge(9, "refactor!: tidy the API"), () =>
      rec("refactor!: tidy the API", "a1", { body: "BREAKING CHANGE: old() is gone" }) +
      rec("test: adapt", "a2"),
    );
    expect(breaking).toEqual(["- old() is gone (#9) by @RXTX4816"]);
    expect(groupCommits(merge(9, "feat!: big")).breaking).toEqual(["- big (#9) by @RXTX4816"]);
  });

  it("lists the commits of a merge that has no PR title", () => {
    const { sections } = groupCommits(
      rec("Merge branch 'topic'", "abc1234", { parents: "p1 p2" }),
      () => rec("fix: a", "a1") + rec("docs: b", "a2"),
    );
    expect(sections).toEqual({ fix: ["- a (a1) by @RXTX4816"], docs: ["- b (a2) by @RXTX4816"] });
  });
});

describe("render", () => {
  it("collapses the sections users do not notice", () => {
    const { sections, breaking } = groupCommits(rec("ci: cache", "1111111") + rec("fix: a", "2222222"));
    const md = render({ from: "", to: "HEAD", repo: "", sections, breaking });
    expect(md).toMatch(/^## Fixes\n\n- a .*\n\n<details>\n<summary>Internal changes<\/summary>\n\n### CI\n\n- cache .*\n\n<\/details>\n$/);
  });

  it("emits sections in order with a breaking block and compare link", () => {
    const { sections, breaking } = groupCommits(
      rec("feat!: big", "1111111") + rec("fix: small", "2222222"),
    );
    const md = render({
      from: "v1.0.0",
      to: "v2.0.0",
      repo: "RXTX4816/cockpit-plugin-base-react",
      sections,
      breaking,
    });
    expect(md).toMatch(/## Breaking changes[\s\S]*## Features[\s\S]*## Fixes/);
    expect(md).toContain(
      "**Full changelog**: https://github.com/RXTX4816/cockpit-plugin-base-react/compare/v1.0.0...v2.0.0",
    );
  });

  it("handles an empty range", () => {
    expect(render({ from: "", to: "HEAD", repo: "", sections: {}, breaking: [] })).toContain(
      "_No notable changes._",
    );
  });
});

// Regression test for the empty-release-notes bug: the CLI is exposed as a bin
// (cockpit-release-notes), so consumers invoke it through a node_modules/.bin
// symlink. The entrypoint guard used to compare import.meta.url against a
// `file://` + process.argv[1] string — which never matches through a symlink,
// because Node resolves the module URL to the real path while argv[1] stays the
// symlink. main() then silently never ran and the process exited 0 having printed
// nothing, so the release workflow's `||` fallback never fired and a release
// shipped with an empty body.
describe("CLI entrypoint", () => {
  // vitest runs from the repo root, so resolve from cwd rather than import.meta.url
  // (which vitest does not always expose as a file: URL).
  const REPO_ROOT = process.cwd();
  const SCRIPT = join(REPO_ROOT, "scripts", "release-notes.mjs");

  function runNotes(entry) {
    // An empty HEAD..HEAD range, deliberately: CI checks out shallow (depth 1), so
    // anything like HEAD~1 doesn't exist there. The render still prints
    // "_No notable changes._", and non-empty output is all this needs to prove —
    // that main() ran at all.
    return execFileSync(process.execPath, [entry, "--to", "HEAD", "--from", "HEAD"], {
      encoding: "utf8",
      cwd: REPO_ROOT,
    });
  }

  it("prints notes when run by its real path", () => {
    expect(runNotes(SCRIPT).trim()).not.toBe("");
  });

  it("prints notes when run through a bin symlink", () => {
    const link = join(mkdtempSync(join(tmpdir(), "cockpit-notes-")), "cockpit-release-notes");
    symlinkSync(SCRIPT, link);
    expect(runNotes(link).trim()).not.toBe("");
  });

  it("reads a real history with a merged, a squashed and a direct change", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cockpit-notes-repo-"));
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=Me", "-c", "user.email=me@example.com", ...args], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      });
    const commit = (message) => git("commit", "-q", "--allow-empty", "-m", message);
    git("init", "-q", "-b", "main");
    commit("feat: already released");
    git("tag", "v1.0.0");
    git("switch", "-q", "-c", "topic");
    commit("wip");
    commit("fix: found on the way");
    git("switch", "-q", "main");
    commit("feat: squashed (#1)");
    git("merge", "-q", "--no-ff", "topic", "-m", "Merge pull request #2 from me/topic", "-m", "refactor: tidy");
    commit("docs: direct");

    const notes = execFileSync(process.execPath, [SCRIPT, "--to", "HEAD", "--repo", "me/x"], {
      encoding: "utf8",
      cwd,
    });
    const lines = notes.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toEqual([
      "- squashed (#1) by Me",
      "- found on the way (#2) by @me",
      "- tidy (#2) by @me",
      expect.stringMatching(/^- direct \([0-9a-f]+\) by Me$/),
    ]);
  });
});
