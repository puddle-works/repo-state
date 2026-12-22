/**
 * What a checkout says about itself: branch, head, changed files, worktrees.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { gitIn } from "./checkout.ts";
import { type Exec, LOCAL_MS, reasonOf } from "./exec.ts";

/** How many file names a snapshot holds. */
export const MAX_NAMES = 50;

/** One file that isn't as committed. */
export const FileSchema = z.object({
  name: z.string().describe(
    "Its path in the checkout; an untracked folder is one name ending in /",
  ),
  kind: z.enum(["changed", "untracked"]),
});

/** One worktree of the repository. */
export const WorktreeSchema = z.object({
  path: z.string(),
  branch: z.string().nullable().describe("Null when no branch is checked out"),
  missing: z.boolean().describe(
    "Its folder is gone, or is no longer a worktree of this repository",
  ),
});
/** One worktree of the repository. */
export type Worktree = z.infer<typeof WorktreeSchema>;

/** What git status says. */
export interface Status {
  /** Null when no branch is checked out. */
  branch: string | null;
  /** The head's SHA; null when there are no commits yet. */
  sha: string | null;
  changed: string[];
  untracked: string[];
}

/** Read the output of `git status --porcelain=v2 -z --branch`. */
export function parseStatus(output: string): Status {
  const status: Status = {
    branch: null,
    sha: null,
    changed: [],
    untracked: [],
  };
  const entries = output.split("\0");
  // Each kind of entry has its own number of fields before the path.
  const pathAfter = (entry: string, fields: number) =>
    entry.split(" ").slice(fields).join(" ");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.startsWith("# branch.oid ")) {
      const sha = pathAfter(entry, 2);
      status.sha = sha === "(initial)" ? null : sha;
    } else if (entry.startsWith("# branch.head ")) {
      const branch = pathAfter(entry, 2);
      status.branch = branch === "(detached)" ? null : branch;
    } else if (entry.startsWith("1 ")) {
      status.changed.push(pathAfter(entry, 8));
    } else if (entry.startsWith("2 ")) {
      status.changed.push(pathAfter(entry, 9));
      i++; // The name it had before.
    } else if (entry.startsWith("u ")) {
      status.changed.push(pathAfter(entry, 10));
    } else if (entry.startsWith("? ")) {
      status.untracked.push(pathAfter(entry, 1));
    }
  }
  return status;
}

/** The checkout's status, or why git can't give it. */
export async function readStatus(
  path: string,
  exec: Exec,
): Promise<Status | { problem: string }> {
  const ask = (...more: string[]) =>
    exec(
      "git",
      gitIn(
        path,
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--no-ahead-behind",
        "--untracked-files=normal",
        ...more,
      ),
      LOCAL_MS,
    );
  let done = await ask();
  if (done.failure === null && done.code !== 0) {
    // Looking for renames can need a file a partial clone doesn't have.
    done = await ask("--no-renames");
  }
  return done.failure || done.code !== 0
    ? { problem: reasonOf(done) }
    : parseStatus(done.stdout);
}

/** A commit's subject; empty when git can't give it. */
export async function readSubject(
  path: string,
  sha: string,
  exec: Exec,
): Promise<string> {
  const done = await exec(
    "git",
    gitIn(path, "log", "-1", "--no-show-signature", "--format=%s", sha, "--"),
    LOCAL_MS,
  );
  return done.stdout.replace(/\n$/, "");
}

/** Every worktree of the checkout's repository; null when git can't list them. */
export async function readWorktrees(
  path: string,
  exec: Exec,
): Promise<Worktree[] | null> {
  const done = await exec(
    "git",
    gitIn(path, "worktree", "list", "--porcelain", "-z"),
    LOCAL_MS,
  );
  if (done.failure || done.code !== 0) return null;
  const records = done.stdout.split("\0\0").filter((r) => r !== "");
  return await Promise.all(records.map(async (record) => {
    const fields = record.split("\0");
    const value = (name: string) =>
      fields.find((f) => f.startsWith(`${name} `))?.slice(name.length + 1);
    const at = value("worktree") ?? "";
    return {
      path: at,
      branch: value("branch")?.replace(/^refs\/heads\//, "") ?? null,
      // git calls one prunable when the folder's link back to it is gone.
      missing: fields.some((f) => /^prunable\b/.test(f)) ||
        await isMissing(at),
    };
  }));
}

async function isMissing(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return false;
  } catch (error) {
    return error instanceof Deno.errors.NotFound;
  }
}
