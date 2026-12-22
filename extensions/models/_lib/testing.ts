/**
 * Throwaway git repos for the tests. Nothing here is used by the extension.
 *
 * @module
 */
import { type Done, type Exec, exec } from "./exec.ts";

const CLEAN = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Tester",
  GIT_AUTHOR_EMAIL: "tester@example.invalid",
  GIT_COMMITTER_NAME: "Tester",
  GIT_COMMITTER_EMAIL: "tester@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-02T03:04:05Z",
  GIT_COMMITTER_DATE: "2026-01-02T03:04:05Z",
};
// The code under test runs git with the environment it was started in.
for (const [name, value] of Object.entries(CLEAN)) Deno.env.set(name, value);
// With this set, a plain git status wouldn't touch the index either.
Deno.env.delete("GIT_OPTIONAL_LOCKS");

/** Run git in a folder and give back what it printed; a failure throws. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await new Deno.Command("git", {
    args: ["-C", cwd, "-c", "protocol.file.allow=always", ...args],
    stdin: "null",
  }).output();
  const text = new TextDecoder();
  if (code !== 0) throw new Error(`git ${args}: ${text.decode(stderr)}`);
  return text.decode(stdout);
}

/** Folders of one test: `root` holds the checkouts, `remote` is a bare repo. */
export interface World {
  home: string;
  root: string;
  remote: string;
  checkout: string;
}

/** Run a test in a new folder that is its home, and remove the folder after. */
export async function inHome(
  test: (home: string) => Promise<void>,
): Promise<void> {
  const home = await Deno.realPath(await Deno.makeTempDir());
  const before = Deno.env.get("HOME");
  Deno.env.set("HOME", home);
  try {
    await Deno.mkdir(`${home}/dev`);
    await test(home);
  } finally {
    if (before === undefined) Deno.env.delete("HOME");
    else Deno.env.set("HOME", before);
    await Deno.remove(home, { recursive: true });
  }
}

/** Write a file and commit it. */
export async function commit(
  checkout: string,
  file: string,
  subject: string,
): Promise<void> {
  await Deno.writeTextFile(`${checkout}/${file}`, `${subject}\n`);
  await git(checkout, "add", "-A");
  await git(checkout, "commit", "-q", "-m", subject);
}

/** Run a test with a checkout called widgets, cloned from a remote with one commit on main. */
export async function inWorld(
  test: (world: World) => Promise<void>,
): Promise<void> {
  await inHome(async (home) => {
    const seed = `${home}/seed`;
    await Deno.mkdir(seed);
    await git(seed, "init", "-q", "-b", "main");
    await commit(seed, "a.ts", "First commit");
    const remote = `${home}/remote.git`;
    await git(home, "clone", "-q", "--bare", seed, remote);
    const checkout = `${home}/dev/widgets`;
    await git(home, "clone", "-q", remote, checkout);
    await test({ home, root: `${home}/dev`, remote, checkout });
  });
}

/** Add a commit to a branch of the remote, made somewhere the checkout can't see. */
export async function commitOnRemote(
  { home, remote }: World,
  file: string,
  branch = "main",
): Promise<string> {
  const other = await Deno.makeTempDir({ dir: home });
  await git(home, "clone", "-q", "-b", branch, remote, other);
  await commit(other, file, `Add ${file}`);
  await git(remote, "fetch", "-q", other, `${branch}:${branch}`);
  return (await git(other, "rev-parse", "HEAD")).trim();
}

/** An address with a made-up login in it, put together here so that no file holds one. */
export function withLogin(login: string, rest: string): string {
  return `https://${login}\u0040${rest}`;
}

/** A finished command. */
export function done(over: Partial<Done> = {}): Done {
  return { code: 0, stdout: "", stderr: "", failure: null, ...over };
}

/** What gh answers for a repository with these totals. */
export function counts(pulls: number, issues: number, enabled = true): Done {
  return done({
    stdout: JSON.stringify({
      data: {
        repository: {
          hasIssuesEnabled: enabled,
          pullRequests: { totalCount: pulls },
          issues: { totalCount: issues },
        },
      },
    }),
  });
}

/** Every command a run made, and the answers of the ones not really run. */
export interface Fake {
  exec: Exec;
  calls: Array<{ program: string; args: string[] }>;
}

/**
 * The real git with a stand-in for gh. `address` is what the remotes' address
 * is said to be, while `git ls-remote` still reads the local folder.
 */
export function fake(
  { gh = counts(1, 0), address, answer }: {
    gh?: Done;
    address?: string;
    answer?: (args: string[]) => Done | undefined;
  } = {},
): Fake {
  const calls: Fake["calls"] = [];
  return {
    calls,
    exec: (program, args, timeoutMs) => {
      calls.push({ program, args });
      if (program === "gh") return Promise.resolve(gh);
      const told = answer?.(args);
      if (told) return Promise.resolve(told);
      if (address && args.includes("get-url")) {
        return exec(program, args, timeoutMs).then((real) =>
          real.code === 0 ? done({ stdout: `${address}\n` }) : real
        );
      }
      return exec(program, args, timeoutMs);
    },
  };
}
