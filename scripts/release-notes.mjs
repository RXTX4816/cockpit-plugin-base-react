#!/usr/bin/env node
// @ts-check
//
// Print Markdown release notes for a tag range, grouped by Conventional Commit
// type instead of the flat list `gh release create --generate-notes` produces.
//
// One line per pull request, whether it was squashed or merged with a merge
// commit; commits pushed straight to the branch get a line each. A merged PR is
// listed by its title. Its commits only get lines of their own when they belong in
// a more important section than the title does, such as a fix inside a refactoring
// PR. Everything users do not notice goes into a collapsed block at the end.
//
// Usage:
//   node scripts/release-notes.mjs --to <tag> [--from <tag>] [--repo <owner/name>]
//
//   --to     the tag/ref being released (default: HEAD)
//   --from   the previous tag (default: `git describe --tags --abbrev=0 <to>^`)
//   --repo   owner/name, for the compare link (default: from `git remote`)
//
// Reads history via `git log`, so the checkout must be unshallow with tags
// (actions/checkout with fetch-depth: 0). A commit counts as breaking if its
// header has a "!" (feat!:, chore(scope)!:) or its body carries a
// "BREAKING CHANGE:" footer — matching the version bumper in
// semantic-release-plugin.yml.

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * True when this file is the program being run.
 *
 * Compares *resolved* paths: run through a bin symlink (node_modules/.bin/
 * cockpit-release-notes), process.argv[1] is the symlink while import.meta.url is
 * the real file, so a naive string compare is false and main() silently never
 * runs — the script then exits 0 having printed nothing. That is exactly how a
 * release shipped with empty notes: the caller's `||` fallback never fired,
 * because there was no failure to fall back from.
 */
function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

/** @param {string[]} args */
function git(args) {
  // Dependabot's commit bodies are long, and Node's default limit is 1 MB.
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).trim();
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  /** @type {Record<string,string>} */
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[++i];
  }
  return o;
}

// type -> section heading, in output order. Anything unmatched -> "Other".
const SECTIONS = [
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
  ["revert", "Reverts"],
  ["refactor", "Refactoring"],
  ["docs", "Documentation"],
  ["test", "Tests"],
  ["build", "Build & Dependencies"],
  ["ci", "CI"],
  ["chore", "Chore"],
  ["other", "Other"],
];

// The sections that stay visible; the others are collapsed.
const USER_FACING = new Set(["feat", "fix", "perf", "revert"]);

const CONVENTIONAL = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<bang>!)?:\s*(?<subject>.+)$/;

/**
 * GitHub handle from a commit author email/name. Squash-merged PRs carry the
 * PR author, usually with a `noreply.github.com` address.
 * @param {string} email
 * @param {string} name
 * @returns {string}
 */
export function authorTag(email, name) {
  const m = email.match(
    /^(?:\d+\+)?([A-Za-z0-9-]+)(?:\[bot\])?@users\.noreply\.github\.com$/,
  );
  if (m) return `@${m[1]}`;
  return name || "";
}

// git log field / record separators (US / RS control chars) so commit bodies,
// which are multi-line, survive parsing.
export const GIT_FORMAT = "%s%x1f%h%x1f%an%x1f%ae%x1f%b%x1f%P%x1e";

/** @typedef {{ subject: string, hash: string, name: string, email: string, body: string, parents: string[] }} Commit */

/**
 * @param {string} raw  output of `git log --format=<GIT_FORMAT>`
 * @returns {Commit[]}
 */
function parseLog(raw) {
  return raw
    .split("\x1e")
    .map((r) => r.replace(/^\s+/, ""))
    .filter(Boolean)
    .map((record) => {
      const [subject, hash, name = "", email = "", body = "", parents = ""] = record.split("\x1f");
      return { subject, hash, name, email, body, parents: parents.split(" ").filter(Boolean) };
    });
}

/**
 * The pull request a GitHub merge commit brought in, or null for any other commit.
 * The title is the first line of the body (the repositories' "PR title" merge
 * message setting); without one there is no title to list the PR by.
 * @param {Commit} commit
 * @returns {{ title: string, number: string, who: string } | null}
 */
export function mergedPullRequest({ subject, body }) {
  const m = subject.match(/^Merge pull request (#\d+) from ([^/\s]+)\/(\S+)$/);
  const title = body.trim().split("\n")[0].trim();
  if (!m || !title) return null;
  // The merge commit's author is whoever pressed the button, not who opened the PR.
  // Bots push to the repository itself, so there the owner is not the author either.
  const bot = m[3].match(/^(dependabot|renovate)\//);
  return { title, number: m[1], who: `@${bot ? bot[1] : m[2]}` };
}

/**
 * Pull the description out of a `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer,
 * per Conventional Commits: everything from the token to the next blank line or
 * end of message, newlines collapsed to spaces.
 * @param {string} body
 * @returns {string | null}
 */
export function breakingFooter(body) {
  // Must start a line and be a real footer token (colon then space or newline) —
  // a mid-sentence mention of the phrase is not a breaking change.
  const m = body.match(/^BREAKING[ -]CHANGE:(?:[ \t]+|[ \t]*$)/im);
  if (!m || m.index === undefined) return null;
  const rest = body.slice(m.index + m[0].length);
  const end = rest.search(/\n[ \t]*\n/); // stop at the next blank line
  const text = (end === -1 ? rest : rest.slice(0, end))
    .trim()
    .replace(/\s*\n\s*/g, " ");
  return text || null;
}

/**
 * Split a commit subject or PR title into its section and the text to show.
 * @param {string} subject
 * @returns {{ key: string, text: string, bang: boolean, prRef: string } | null} null for version-bump noise
 */
function classify(subject) {
  const m = subject.match(CONVENTIONAL);
  const type = m?.groups?.type ?? "";
  const scope = m?.groups?.scope;

  if (type === "chore" && /^(release|bump version|v?\d+\.\d+\.\d+)/i.test(m?.groups?.subject ?? "")) {
    return null;
  }

  let key = SECTIONS.find(([t]) => t === type)?.[0] ?? "other";
  if (type === "chore" && /deps/i.test(scope ?? "")) key = "build";

  const scopePrefix = scope && key !== "build" ? `**${scope}:** ` : "";
  const text = (m?.groups?.subject ?? subject).replace(/\s*\(#\d+\)\s*$/, "");
  // Squash merges carry "(#NN)" in the subject.
  const prRef = (subject.match(/\(#\d+\)\s*$/) || [""])[0].trim();
  return { key, text: `${scopePrefix}${text}`, bang: Boolean(m?.groups?.bang), prRef };
}

/** @param {string} key */
const rank = (key) => SECTIONS.findIndex(([k]) => k === key);

/**
 * @param {string} raw  output of `git log --first-parent --format=<GIT_FORMAT>`
 * @param {(merge: Commit) => string} [mergedLog]  the same output for the commits a merge brought in
 * @returns {{ sections: Record<string, string[]>, breaking: string[] }}
 */
export function groupCommits(raw, mergedLog = () => "") {
  /** @type {Record<string, string[]>} */
  const sections = {};
  /** @type {string[]} */
  const breaking = [];

  /** @param {string[]} list @param {string} line */
  const add = (list, line) => {
    if (!list.includes(line)) list.push(line);
  };

  /** @param {Commit} commit */
  const addCommit = ({ subject, hash, name, email, body }) => {
    const c = classify(subject);
    if (!c) return;
    const who = authorTag(email, name);
    const suffix = ` ${c.prRef || `(${hash})`}${who ? ` by ${who}` : ""}`;
    add((sections[c.key] ??= []), `- ${c.text}${suffix}`);
    // Breaking iff the header has "!" or the body carries a real footer — never
    // from a substring match, so prose mentioning the phrase is safe.
    const footer = breakingFooter(body);
    if (c.bang || footer) add(breaking, `- ${footer || c.text}${suffix}`);
  };

  for (const commit of parseLog(raw)) {
    if (commit.parents.length < 2) {
      addCommit(commit);
      continue;
    }

    const inner = parseLog(mergedLog(commit));
    const pr = mergedPullRequest(commit);
    if (!pr) {
      inner.forEach(addCommit);
      continue;
    }

    const title = classify(pr.title);
    const suffix = ` (${pr.number}) by ${pr.who}`;
    if (title) add((sections[title.key] ??= []), `- ${title.text}${suffix}`);

    /** @type {string[]} */
    const breaks = [];
    for (const { subject, body } of inner) {
      const c = classify(subject);
      if (!c) continue;
      const moreImportant = !title || rank(c.key) < rank(title.key);
      if (USER_FACING.has(c.key) && moreImportant && c.text !== title?.text) {
        add((sections[c.key] ??= []), `- ${c.text}${suffix}`);
      }
      const footer = breakingFooter(body);
      if (c.bang || footer) breaks.push(`- ${footer || c.text}${suffix}`);
    }
    if (title?.bang && breaks.length === 0) breaks.push(`- ${title.text}${suffix}`);
    breaks.forEach((line) => add(breaking, line));
  }

  return { sections, breaking };
}

/**
 * @param {{ from: string, to: string, repo: string, sections: Record<string,string[]>, breaking: string[] }} p
 */
export function render({ from, to, repo, sections, breaking }) {
  const out = [];
  if (breaking.length) {
    out.push("## Breaking changes", "", ...breaking, "");
  }
  const filled = SECTIONS.filter(([key]) => sections[key]?.length);
  for (const [key, heading] of filled.filter(([k]) => USER_FACING.has(k))) {
    out.push(`## ${heading}`, "", ...sections[key], "");
  }
  if (out.length === 0) out.push("_No notable changes._", "");
  const internal = filled.filter(([k]) => !USER_FACING.has(k));
  if (internal.length) {
    // GitHub only renders Markdown inside <details> after a blank line.
    out.push("<details>", "<summary>Internal changes</summary>", "");
    for (const [key, heading] of internal) out.push(`### ${heading}`, "", ...sections[key], "");
    out.push("</details>", "");
  }
  if (repo && from) {
    out.push(`**Full changelog**: https://github.com/${repo}/compare/${from}...${to}`);
  }
  return out.join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const to = args.to || "HEAD";
  let from = args.from;
  if (!from) {
    try {
      from = git(["describe", "--tags", "--abbrev=0", `${to}^`]);
    } catch {
      from = git(["rev-list", "--max-parents=0", "HEAD"]).split("\n").pop() || "";
    }
  }
  let repo = args.repo;
  if (!repo) {
    try {
      const url = git(["remote", "get-url", "origin"]);
      repo = (url.match(/github\.com[:/]([^/]+\/[^/.]+)/) || [])[1] || "";
    } catch {
      repo = "";
    }
  }

  const range = from ? `${from}..${to}` : to;
  const format = `--format=${GIT_FORMAT}`;
  const raw = git(["log", range, "--first-parent", format]);
  const { sections, breaking } = groupCommits(raw, ({ parents: [main, ...merged] }) =>
    git(["log", "--no-merges", format, ...merged, `^${main}`, ...(from ? [`^${from}`] : [])]),
  );
  process.stdout.write(render({ from, to, repo, sections, breaking }) + "\n");
}

if (isMain()) {
  main();
}
