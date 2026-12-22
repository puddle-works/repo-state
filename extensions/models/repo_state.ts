/**
 * @puddleworks/repo-state — Repository and branch state snapshot
 *
 * For one local git checkout, answer its branch and head, whether it is clean, its worktrees, how it stands against its upstream on GitHub and its open pull request and issue counts, and keep each answer as a snapshot, without fetching, changing the checkout or calling a model.
 *
 * Output: One snapshot per run: the checkout's path; its branch, or that no branch is checked out; the head SHA and subject; clean, or the counts and names of changed and untracked files, up to 50 names in all and how many more there are; every worktree with its branch, and whether its folder is missing; its standing against the branch's upstream on GitHub, read with git ls-remote and never fetched: same, ahead, behind or diverged with counts, "remote has commits not fetched" when that commit is not in the local repo, no upstream, or the upstream branch is no longer there; and the open pull request and issue counts read with gh, or that they are unavailable. A remote that cannot be read is reported as such and the rest is still answered. A directory that does not exist or is not the top of a git checkout is answered "That is not a git checkout."
 *
 * Out of scope:
 * - git fetch, pull, stash or any change to the checkout or its refs
 * - Pass or fail rules about the state (a later revision)
 * - Scanning every repo under the root at once (#166)
 *
 * `run` asks git and gh only things that read. How that is kept so is in
 * `_lib/exec.ts`.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  addressOf,
  readStanding,
  readUpstream,
  remoteNames,
  type Standing,
  StandingSchema,
  type Upstream,
} from "./_lib/upstream.ts";
import { findCheckout, withTilde } from "./_lib/checkout.ts";
import { type Exec, exec, oneLine } from "./_lib/exec.ts";
import {
  countOpen,
  type GitHub,
  GitHubSchema,
  repositoryOf,
} from "./_lib/github.ts";
import {
  FileSchema,
  MAX_NAMES,
  readStatus,
  readSubject,
  readWorktrees,
  WorktreeSchema,
} from "./_lib/local.ts";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  root: z.string().min(1).default("~/dev").describe(
    "Folder that holds the checkouts. Default ~/dev.",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  checkout: z.string().min(1).describe(
    "The name of a checkout's directory directly under the root folder, such as builder-workbench, or the full path of one.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** The state of one checkout. */
export const SnapshotSchema = z.object({
  path: z.string().describe("The checkout's full path"),
  problem: z.string().nullable().describe(
    "Why git can't read the checkout; null when it can. Then nothing else is known.",
  ),
  branch: z.string().nullable().describe("Null when no branch is checked out"),
  head: z.object({ sha: z.string(), subject: z.string() }).nullable().describe(
    "The commit checked out; null when there are none yet",
  ),
  clean: z.boolean().nullable(),
  changed: z.number().int().nullable().describe("How many files are changed"),
  untracked: z.number().int().nullable().describe(
    "How many files and folders are untracked",
  ),
  files: z.array(FileSchema).describe(
    `Their names, changed ones first, ${MAX_NAMES} at most`,
  ),
  filesLeftOut: z.number().int().describe("How many names are left out"),
  worktrees: z.array(WorktreeSchema).nullable().describe(
    "Null when git can't list them",
  ),
  standing: StandingSchema.nullable(),
  github: GitHubSchema.nullable(),
  text: z.string().describe("The answer"),
});
/** The state of one checkout. */
export type Snapshot = z.infer<typeof SnapshotSchema>;

/** What a run stores: one snapshot, or no items when there is no such checkout. */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(SnapshotSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const short = (sha: string) => sha.slice(0, 7);
/** A path or a name in the answer. */
const shown = (name: string) => oneLine(withTilde(name));

/** The line that says how the branch stands against its upstream. */
function standingLine(standing: Standing, branch: string | null): string {
  const { state, ahead, behind, sha, problem } = standing;
  const where = oneLine(standing.upstream ?? "") +
    (standing.onGitHub ? " on GitHub" : "");
  const unsure = standing.shallow ? " (shallow clone, may be wrong)" : "";
  switch (state) {
    case "same":
      return `Same as ${where}`;
    case "ahead":
      return `Ahead of ${where} by ${ahead}${unsure}`;
    case "behind":
      return `Behind ${where} by ${behind}${unsure}`;
    case "diverged":
      return `Diverged from ${where}: ${ahead} ahead, ${behind} behind${unsure}`;
    case "not-fetched":
      return `The remote has commits not fetched: ${where} is at ${
        short(sha ?? "")
      }`;
    case "gone":
      return `The upstream branch ${
        oneLine(standing.upstream ?? "")
      } is no longer ${standing.onGitHub ? "on GitHub" : "there"}`;
    case "no-commits":
      return `No commits yet to compare with ${where}`;
    case "unreadable":
      return `${where} can't be ${sha ? "compared" : "read"}: ${problem}`;
    case "none":
      if (branch === null) return "No upstream, as no branch is checked out";
      return problem ? `No upstream, ${oneLine(problem)}` : "No upstream";
  }
}

/** The line with the open pull request and issue counts. */
function countsLine(github: GitHub): string {
  if (github.repository === null) {
    return `Open pull requests and issues: unavailable, ${github.problem}`;
  }
  const where = `${github.repository} on GitHub: `;
  if (github.pullRequests === null || github.issues === null) {
    return `${where}open pull requests and issues unavailable, ${github.problem}`;
  }
  return where + plural(github.pullRequests, "open pull request") + ", " +
    (github.issuesEnabled
      ? plural(github.issues, "open issue")
      : "issues turned off");
}

/** The answer for a checkout git can read. */
function answer(s: Omit<Snapshot, "text">): string {
  const on = s.branch === null
    ? "No branch checked out"
    : `On ${oneLine(s.branch)}`;
  const lines = [
    shown(s.path),
    s.head
      ? `${on}${s.branch === null ? "," : ""} at ${short(s.head.sha)}: ${
        oneLine(s.head.subject)
      }`
      : `${on}, no commits yet`,
  ];
  if (s.standing) lines.push(standingLine(s.standing, s.branch));
  if (s.github) lines.push(countsLine(s.github));
  lines.push(
    s.clean
      ? "Clean"
      : `Not clean: ${s.changed} changed, ${s.untracked} untracked`,
    ...s.files.map(({ name, kind }) =>
      `- ${oneLine(name)}${kind === "untracked" ? " (untracked)" : ""}`
    ),
  );
  if (s.filesLeftOut) lines.push(`… and ${s.filesLeftOut} more`);
  if (s.worktrees === null) lines.push("Worktrees: git can't list them");
  else {
    lines.push(
      `${plural(s.worktrees.length, "worktree")}:`,
      ...s.worktrees.map(({ path, branch, missing }) =>
        `- ${shown(path)}${
          branch === null ? ", no branch checked out" : ` on ${oneLine(branch)}`
        }${missing ? " (missing)" : ""}`
      ),
    );
  }
  return lines.join("\n");
}

/** Count what is open in the checkout's repository on github.com. */
async function countsOf(
  path: string,
  upstream: Upstream | null,
  exec: Exec,
): Promise<GitHub> {
  let repository = repositoryOf(upstream?.address ?? "");
  if (repository === null) {
    let address = await addressOf(path, "origin", exec);
    if (address === null) {
      const names = await remoteNames(path, exec);
      if (names.length === 1) address = await addressOf(path, names[0], exec);
    }
    repository = repositoryOf(address ?? "");
  }
  if (repository !== null) return await countOpen(repository, exec);
  return {
    repository,
    pullRequests: null,
    issues: null,
    issuesEnabled: null,
    problem: "no remote on github.com",
  };
}

/** Take a snapshot of one checkout: one item, or none when there is no such checkout. */
export async function run(
  args: RunArgs,
  settings: GlobalArgs,
  using: Exec = exec,
): Promise<Snapshot[]> {
  const found = await findCheckout(args.checkout, settings.root, using);
  if (found === null) return [];
  const { path } = found;
  const status = found.problem === null
    ? await readStatus(path, using)
    : { problem: found.problem };
  if ("problem" in status) {
    // Not a failed run: by phrase that would go to a model, without the reason.
    return [{
      path,
      problem: status.problem,
      branch: null,
      head: null,
      clean: null,
      changed: null,
      untracked: null,
      files: [],
      filesLeftOut: 0,
      worktrees: null,
      standing: null,
      github: null,
      text: `Git can't read ${shown(path)}: ${
        status.problem.replaceAll(path, withTilde(path))
      }`,
    }];
  }
  const { branch, sha, changed, untracked } = status;
  const upstream = branch === null
    ? null
    : await readUpstream(path, branch, using);
  const [subject, worktrees, standing, github] = await Promise.all([
    sha === null ? "" : readSubject(path, sha, using),
    readWorktrees(path, using),
    readStanding(path, status, upstream, using),
    countsOf(path, upstream, using),
  ]);
  const files = [
    ...changed.map((name) => ({ name, kind: "changed" as const })),
    ...untracked.map((name) => ({ name, kind: "untracked" as const })),
  ];
  const snapshot = {
    path,
    problem: null,
    branch,
    head: sha === null ? null : { sha, subject },
    clean: files.length === 0,
    changed: changed.length,
    untracked: untracked.length,
    files: files.slice(0, MAX_NAMES),
    filesLeftOut: Math.max(0, files.length - MAX_NAMES),
    worktrees,
    standing,
    github,
  };
  return [{ ...snapshot, text: answer(snapshot) }];
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

interface MethodContext {
  globalArgs: GlobalArgs;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/repo-state` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/repo-state",
  version: "2026.12.22.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        'One snapshot per run: the checkout\'s path; its branch, or that no branch is checked out; the head SHA and subject; clean, or the counts and names of changed and untracked files, up to 50 names in all and how many more there are; every worktree with its branch, and whether its folder is missing; its standing against the branch\'s upstream on GitHub, read with git ls-remote and never fetched: same, ahead, behind or diverged with counts, "remote has commits not fetched" when that commit is not in the local repo, no upstream, or the upstream branch is no longer there; and the open pull request and issue counts read with gh, or that they are unavailable. A remote that cannot be read is reported as such and the rest is still answered. A directory that does not exist or is not the top of a git checkout is answered "That is not a git checkout."',
      schema: ResultSchema,
      lifetime: "infinite" as const,
      // Every checkout's snapshots share this name.
      garbageCollection: 200,
    },
  },
  methods: {
    run: {
      description:
        "For one local git checkout, answer its branch and head, whether it is clean, its worktrees, how it stands against its upstream on GitHub and its open pull request and issue counts, and keep each answer as a snapshot, without fetching, changing the checkout or calling a model.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        const items = await behaviour.run(args, context.globalArgs);
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
