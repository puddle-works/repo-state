/**
 * How the branch stands against its upstream, read from the remote itself and
 * never fetched.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { gitIn, withTilde } from "./checkout.ts";
import {
  type Exec,
  LOCAL_MS,
  NETWORK_MS,
  reasonOf,
  withoutLogin,
} from "./exec.ts";
import { repositoryOf } from "./github.ts";
import type { Status } from "./local.ts";

/** How a branch stands against its upstream. */
export const StandingSchema = z.object({
  state: z.enum([
    "same",
    "ahead",
    "behind",
    "diverged",
    "not-fetched",
    "none",
    "gone",
    "no-commits",
    "unreadable",
  ]).describe(
    "not-fetched: the remote's commit isn't in the local repo. gone: the upstream branch is no longer on the remote.",
  ),
  upstream: z.string().nullable().describe(
    "The upstream branch, such as origin/main; null when there is none",
  ),
  onGitHub: z.boolean().describe("Whether its remote is on github.com"),
  sha: z.string().nullable().describe("The upstream branch's commit now"),
  ahead: z.number().int().nullable(),
  behind: z.number().int().nullable(),
  shallow: z.boolean().describe(
    "Whether the counts come from a shallow clone, and so may be wrong",
  ),
  problem: z.string().nullable().describe(
    "Why it is unreadable, or the local branch it follows when it has none",
  ),
});
/** How a branch stands against its upstream. */
export type Standing = z.infer<typeof StandingSchema>;

/** A branch's upstream as git's settings give it. */
export interface Upstream {
  /** What git is asked with: a remote's name, or an address. */
  remote: string;
  /** The branch there, without refs/heads/. */
  branch: string;
  ref: string;
  /** The remote's address; null when it has none. */
  address: string | null;
  /** How it is shown, such as origin/main. */
  label: string;
}

/** A setting's values, none when it isn't set, or why git can't say. */
async function setting(
  path: string,
  name: string,
  exec: Exec,
): Promise<string[] | { problem: string }> {
  const done = await exec(
    "git",
    gitIn(path, "config", "--get-all", name),
    LOCAL_MS,
  );
  // git ends with 1 for a setting that isn't there.
  if (done.code === 1) return [];
  if (done.failure || done.code !== 0) return { problem: reasonOf(done) };
  return done.stdout.replace(/\n$/, "").split("\n");
}

/** A remote's address by its name; null when no remote has that name. */
export async function addressOf(
  path: string,
  remote: string,
  exec: Exec,
): Promise<string | null> {
  const done = await exec(
    "git",
    gitIn(path, "remote", "get-url", "--", remote),
    LOCAL_MS,
  );
  return done.code === 0 ? done.stdout.split("\n")[0] : null;
}

/** The names of the checkout's remotes. */
export async function remoteNames(path: string, exec: Exec): Promise<string[]> {
  const done = await exec("git", gitIn(path, "remote"), LOCAL_MS);
  return done.stdout.split("\n").filter((name) => name !== "");
}

/**
 * The branch's upstream; null when it has none, or why git can't say. `remote`
 * is . for a local branch.
 */
export async function readUpstream(
  path: string,
  branch: string,
  exec: Exec,
): Promise<Upstream | { problem: string } | null> {
  const [remotes, refs] = await Promise.all([
    setting(path, `branch.${branch}.remote`, exec),
    setting(path, `branch.${branch}.merge`, exec),
  ]);
  if ("problem" in remotes) return remotes;
  if ("problem" in refs) return refs;
  // As git reads them: the last remote, and the first branch, by its full name.
  const remote = remotes.at(-1);
  const ref = refs.at(0);
  if (!remote || !ref || !/^(?:HEAD$|refs\/)/.test(ref)) return null;
  const name = ref.replace(/^refs\/heads\//, "");
  if (remote === ".") {
    return { remote, ref, branch: name, address: null, label: name };
  }
  // git can have settings of its own for an address, and then takes it for a
  // remote's name too. No real name has a colon or is its own address.
  const named = remote.includes(":")
    ? null
    : await addressOf(path, remote, exec);
  if (named !== null && named !== remote) {
    return {
      remote,
      ref,
      branch: name,
      address: named,
      label: `${remote}/${name}`,
    };
  }
  // Not a remote's name, so git takes it as an address.
  const place = repositoryOf(remote) ?? withTilde(withoutLogin(remote));
  return {
    remote,
    ref,
    branch: name,
    address: remote,
    label: `${name} of ${place}`,
  };
}

/** How the checked out branch stands against its upstream now. */
export async function readStanding(
  path: string,
  { sha }: Status,
  upstream: Upstream | { problem: string } | null,
  exec: Exec,
): Promise<Standing> {
  const standing: Standing = {
    state: "none",
    upstream: null,
    onGitHub: false,
    sha: null,
    ahead: null,
    behind: null,
    shallow: false,
    problem: null,
  };
  if (upstream === null) return standing;
  if ("problem" in upstream) {
    return { ...standing, state: "unreadable", problem: upstream.problem };
  }
  if (upstream.remote === ".") {
    return { ...standing, problem: `only the local branch ${upstream.branch}` };
  }
  standing.upstream = upstream.label;
  standing.onGitHub = repositoryOf(upstream.address ?? "") !== null;
  if (sha === null) return { ...standing, state: "no-commits" };
  const unreadable = (problem: string): Standing => ({
    ...standing,
    state: "unreadable",
    problem,
  });

  const listed = await exec(
    "git",
    gitIn(path, "ls-remote", "--", upstream.remote, upstream.ref),
    NETWORK_MS,
  );
  if (listed.failure || listed.code !== 0) {
    return unreadable(reasonOf(listed));
  }
  // git also lists refs that only end in the one asked for.
  const there = listed.stdout.split("\n").map((line) => line.split("\t"))
    .find(([, ref]) => ref === upstream.ref)?.[0];
  if (there === undefined) return { ...standing, state: "gone" };
  standing.sha = there;
  if (there === sha) return { ...standing, state: "same", ahead: 0, behind: 0 };

  const local = await exec(
    "git",
    // A git too old for the option refuses it, and so can't fetch the commit.
    gitIn(path, "--no-lazy-fetch", "cat-file", "-e", there),
    LOCAL_MS,
  );
  if (local.code === 129) return unreadable("git 2.45 or later is needed");
  if (local.failure) return unreadable(reasonOf(local));
  if (local.code !== 0) return { ...standing, state: "not-fetched" };

  const [counted, shallow] = await Promise.all([
    exec(
      "git",
      gitIn(path, "rev-list", "--left-right", "--count", `${sha}...${there}`),
      LOCAL_MS,
    ),
    exec(
      "git",
      gitIn(path, "rev-parse", "--is-shallow-repository"),
      LOCAL_MS,
    ),
  ]);
  const counts = /^(\d+)\t(\d+)$/.exec(counted.stdout.trim());
  if (!counts) return unreadable(reasonOf(counted));
  const [ahead, behind] = [Number(counts[1]), Number(counts[2])];
  return {
    ...standing,
    state: ahead && behind ? "diverged" : ahead ? "ahead" : "behind",
    ahead,
    behind,
    shallow: shallow.stdout.trim() === "true",
  };
}
