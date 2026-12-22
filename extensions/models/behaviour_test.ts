/**
 * Tests of a whole run, on real git repos in temporary folders, with a
 * stand-in for gh.
 *
 * @module
 */
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { type Exec, exec } from "./_lib/exec.ts";
import {
  commit,
  commitOnRemote,
  done,
  fake,
  git,
  inHome,
  inWorld,
  withLogin,
} from "./_lib/testing.ts";
import {
  GlobalArgsSchema,
  model,
  ResultSchema,
  run,
  type Snapshot,
} from "./repo_state.ts";

const GITHUB = "https://github.com/acme/widgets.git";
const SETTINGS = GlobalArgsSchema.parse({});

async function snapshot(
  checkout = "widgets",
  using: Exec = fake({ address: GITHUB }).exec,
): Promise<Snapshot> {
  const items = await run({ checkout }, SETTINGS, using);
  assertEquals(items.length, 1);
  ResultSchema.parse({
    args: { checkout },
    items,
    ranAt: new Date().toISOString(),
  });
  return items[0];
}
const shortHead = async (path: string) =>
  (await git(path, "rev-parse", "--short=7", "HEAD")).trim();
/** The line of the answer that says how the branch stands. */
const standing = (s: Snapshot) => s.text.split("\n")[2];
const headLine = (s: Snapshot) => s.text.split("\n")[1];

Deno.test("AC1: the answer has the branch, head, standing, counts, files and worktrees", async () => {
  await inWorld(async (world) => {
    const { checkout, root } = world;
    await commit(checkout, "src.ts", "Add the second widget");
    await git(checkout, "worktree", "add", "-q", "-b", "fix/a", `${root}/fix`);
    await Deno.remove(`${root}/fix`, { recursive: true });
    await Deno.writeTextFile(`${checkout}/a.ts`, "changed\n");
    await Deno.writeTextFile(`${checkout}/new.ts`, "");
    await git(checkout, "add", "new.ts");
    await Deno.mkdir(`${checkout}/notes`);
    await Deno.writeTextFile(`${checkout}/notes/one.md`, "");
    const sha = (await git(checkout, "rev-parse", "HEAD")).trim();
    const upstreamSha = (await git(checkout, "rev-parse", "origin/main"))
      .trim();
    const { text, ...fields } = await snapshot();
    assertEquals(
      text,
      `~/dev/widgets
On main at ${sha.slice(0, 7)}: Add the second widget
Ahead of origin/main on GitHub by 1
acme/widgets on GitHub: 1 open pull request, 0 open issues
Not clean: 2 changed, 1 untracked
- a.ts
- new.ts
- notes/ (untracked)
2 worktrees:
- ~/dev/widgets on main
- ~/dev/fix on fix/a (missing)`,
    );
    assertEquals(fields, {
      path: checkout,
      problem: null,
      branch: "main",
      head: { sha, subject: "Add the second widget" },
      clean: false,
      changed: 2,
      untracked: 1,
      files: [
        { name: "a.ts", kind: "changed" },
        { name: "new.ts", kind: "changed" },
        { name: "notes/", kind: "untracked" },
      ],
      filesLeftOut: 0,
      worktrees: [
        { path: checkout, branch: "main", missing: false },
        { path: `${root}/fix`, branch: "fix/a", missing: true },
      ],
      standing: {
        state: "ahead",
        upstream: "origin/main",
        onGitHub: true,
        sha: upstreamSha,
        ahead: 1,
        behind: 0,
        shallow: false,
        problem: null,
      },
      github: {
        repository: "acme/widgets",
        pullRequests: 1,
        issues: 0,
        issuesEnabled: true,
        problem: null,
      },
    });
  });
});

Deno.test("AC1: a clean checkout says so", async () => {
  await inWorld(async ({ checkout }) => {
    const s = await snapshot();
    assertEquals([s.clean, s.changed, s.untracked, s.files], [true, 0, 0, []]);
    assertEquals(
      s.text,
      `~/dev/widgets
On main at ${await shortHead(checkout)}: First commit
Same as origin/main on GitHub
acme/widgets on GitHub: 1 open pull request, 0 open issues
Clean
1 worktree:
- ~/dev/widgets on main`,
    );
  });
});

Deno.test("a worktree whose folder is there but no longer belongs to the repo is missing too", async () => {
  await inWorld(async ({ checkout, root }) => {
    await git(checkout, "worktree", "add", "-q", "-b", "fix", `${root}/fix`);
    assertEquals((await snapshot()).worktrees?.[1].missing, false);
    await Deno.remove(`${root}/fix/.git`);
    const s = await snapshot();
    assertEquals(s.worktrees?.[1].missing, true);
    assert(s.text.endsWith("- ~/dev/fix on fix (missing)"));
  });
});

Deno.test("every kind of change is one name: renamed, deleted, staged and conflicted", async () => {
  await inWorld(async ({ checkout }) => {
    for (const name of ["b", "c", "d", "e"]) await commit(checkout, name, name);
    await git(checkout, "mv", "b", "renamed to");
    await Deno.remove(`${checkout}/c`);
    await Deno.writeTextFile(`${checkout}/d`, "staged");
    await git(checkout, "add", "d");
    await Deno.writeTextFile(`${checkout}/d`, "and changed again");
    const names = (s: Snapshot) => s.files.map((f) => f.name).sort();
    let s = await snapshot();
    assertEquals(names(s), ["c", "d", "renamed to"]);
    assertEquals([s.changed, s.untracked], [3, 0]);

    await git(checkout, "reset", "-q", "--hard");
    await git(checkout, "checkout", "-q", "-b", "other", "HEAD~1");
    await commit(checkout, "a.ts", "theirs");
    await git(checkout, "checkout", "-q", "main");
    await commit(checkout, "a.ts", "ours");
    await assertRejects(() => git(checkout, "merge", "-q", "other"));
    s = await snapshot();
    assertEquals(names(s), ["a.ts"]);
    assertEquals(s.changed, 1);
  });
});

Deno.test("50 names are given, and past that how many more", async () => {
  await inWorld(async ({ checkout }) => {
    await Deno.writeTextFile(`${checkout}/a.ts`, "changed");
    for (let i = 0; i < 49; i++) {
      await Deno.writeTextFile(`${checkout}/n${i}`, "");
    }
    let s = await snapshot();
    assertEquals([s.files.length, s.filesLeftOut], [50, 0]);
    assertEquals(s.text.includes("more"), false);
    await Deno.writeTextFile(`${checkout}/n49`, "");
    await Deno.writeTextFile(`${checkout}/n50`, "");
    s = await snapshot();
    assertEquals([s.changed, s.untracked], [1, 51]);
    assertEquals([s.files.length, s.filesLeftOut], [50, 2]);
    // Changed ones come first, so they are the last to be left out.
    assertEquals(s.files[0], { name: "a.ts", kind: "changed" });
    assert(s.text.includes("(untracked)\n… and 2 more\n1 worktree:"));
  });
});

Deno.test("odd names stay whole in the fields and on one line in the answer", async () => {
  await inWorld(async ({ checkout }) => {
    const odd = ["two words", "line\nbreak", "right\u202eleft", "- dash", "é"];
    for (const name of odd) await Deno.writeTextFile(`${checkout}/${name}`, "");
    const s = await snapshot();
    assertEquals(
      s.files.map((f) => f.name.normalize("NFC")).sort(),
      [...odd].sort(),
    );
    assert(s.text.includes("\n- line break (untracked)\n"));
    assert(s.text.includes("\n- rightleft (untracked)\n"));
    assertEquals(/\u202e/.test(s.text), false);
  });
});

Deno.test("untracked files are listed even when the user's git leaves them out", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "config", "status.showUntrackedFiles", "no");
    await Deno.writeTextFile(`${checkout}/new`, "");
    assertEquals((await snapshot()).untracked, 1);
  });
});

Deno.test("a long subject is cut in the answer and kept in the fields", async () => {
  await inWorld(async ({ checkout }) => {
    const long = "word ".repeat(80).trim();
    await commit(checkout, "b", long);
    const s = await snapshot();
    assertEquals(s.head?.subject, long);
    assert(headLine(s).length < 250);
    assert(headLine(s).endsWith("…"));
  });
});

Deno.test("no branch checked out", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "checkout", "-q", "--detach");
    const s = await snapshot();
    assertEquals(s.branch, null);
    assertEquals(
      headLine(s),
      `No branch checked out, at ${await shortHead(checkout)}: First commit`,
    );
    assertEquals(s.standing?.state, "none");
    assertEquals(standing(s), "No upstream, as no branch is checked out");
    assert(s.text.endsWith("- ~/dev/widgets, no branch checked out"));
  });
});

Deno.test("PR1-6: with no commits yet, nothing is said about the upstream branch being gone", async () => {
  await inHome(async (home) => {
    await git(home, "init", "-q", "--bare", "-b", "main", "empty.git");
    await git(home, "clone", "-q", `${home}/empty.git`, `${home}/dev/new`);
    const s = await snapshot("new");
    assertEquals([s.branch, s.head], ["main", null]);
    assertEquals(headLine(s), "On main, no commits yet");
    assertEquals(s.standing?.state, "no-commits");
    assertEquals(
      standing(s),
      "No commits yet to compare with origin/main on GitHub",
    );
    await git(home, "init", "-q", "-b", "main", `${home}/dev/alone`);
    const alone = await snapshot("alone");
    assertEquals(alone.standing?.state, "none");
    assertEquals(standing(alone), "No upstream");
  });
});

Deno.test("behind and diverged have counts once the commits are local", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await commitOnRemote(world, "x");
    await commitOnRemote(world, "y");
    await git(checkout, "fetch", "-q");
    let s = await snapshot();
    assertEquals(standing(s), "Behind origin/main on GitHub by 2");
    assertEquals([s.standing?.ahead, s.standing?.behind], [0, 2]);
    await commit(checkout, "mine", "Mine");
    s = await snapshot();
    assertEquals(
      standing(s),
      "Diverged from origin/main on GitHub: 1 ahead, 2 behind",
    );
    assertEquals(s.standing?.state, "diverged");
  });
});

Deno.test("the standing is against GitHub's branch now, not the last fetch", async () => {
  await inWorld(async ({ checkout, remote }) => {
    await commit(checkout, "b", "Second");
    // The remote gets the commit without the checkout knowing.
    await git(remote, "fetch", "-q", checkout, "main:main");
    assertEquals(
      (await git(checkout, "status", "-sb")).split("\n")[0],
      "## main...origin/main [ahead 1]",
    );
    assertEquals(standing(await snapshot()), "Same as origin/main on GitHub");
  });
});

Deno.test("the upstream may have another name, and only that exact branch counts", async () => {
  await inWorld(async (world) => {
    const { checkout, remote } = world;
    await git(remote, "branch", "release", "main");
    // ls-remote also gives branches that only end in the name asked for.
    await git(remote, "branch", "a/refs/heads/release", "main");
    await commitOnRemote(world, "z", "a/refs/heads/release");
    await git(checkout, "fetch", "-q");
    await git(checkout, "checkout", "-q", "-b", "mine", "origin/release");
    const s = await snapshot();
    assertEquals(s.standing?.upstream, "origin/release");
    assertEquals(standing(s), "Same as origin/release on GitHub");
  });
});

Deno.test("AC2: a remote commit that isn't local gives no counts, and isn't fetched", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await commit(checkout, "mine", "Mine");
    const sha = await commitOnRemote(world, "x");
    const s = await snapshot();
    assertEquals(
      standing(s),
      `The remote has commits not fetched: origin/main on GitHub is at ${
        sha.slice(0, 7)
      }`,
    );
    assertEquals(s.standing, {
      state: "not-fetched",
      upstream: "origin/main",
      onGitHub: true,
      sha,
      ahead: null,
      behind: null,
      shallow: false,
      problem: null,
    });
    await assertRejects(() => git(checkout, "cat-file", "-e", sha));
  });
});

Deno.test("AC2: a partial clone doesn't fetch the commit either", async () => {
  await inWorld(async (world) => {
    const { home, remote } = world;
    await git(remote, "config", "uploadpack.allowFilter", "true");
    await git(remote, "config", "uploadpack.allowAnySHA1InWant", "true");
    const partial = `${home}/dev/partial`;
    await git(
      home,
      "clone",
      "-q",
      "--filter=blob:none",
      `file://${remote}`,
      partial,
    );
    const sha = await commitOnRemote(world, "x");
    const s = await snapshot("partial");
    assertEquals(s.standing?.state, "not-fetched");
    await assertRejects(() =>
      git(partial, "--no-lazy-fetch", "cat-file", "-e", sha)
    );
  });
});

Deno.test("PR1-7: a git too old to promise no fetch claims nothing", async () => {
  await inWorld(async (world) => {
    await commitOnRemote(world, "x");
    const { exec, calls } = fake({
      address: GITHUB,
      answer: (args) =>
        args.includes("cat-file")
          ? done({ code: 129, stderr: "unknown option: --no-lazy-fetch\n" })
          : undefined,
    });
    const s = await snapshot("widgets", exec);
    assertEquals(s.standing?.state, "unreadable");
    assertEquals(
      standing(s),
      "origin/main on GitHub can't be compared: git 2.45 or later is needed",
    );
    const looked = calls.filter((c) => c.args.includes("cat-file"));
    assertEquals(looked.length, 1);
    assert(looked[0].args.includes("--no-lazy-fetch"));
  });
});

Deno.test("PR1-8: a status that fails in a partial clone is asked again without renames", async () => {
  await inWorld(async ({ checkout }) => {
    await Deno.writeTextFile(`${checkout}/new`, "");
    const failing = (args: string[]) =>
      args.includes("status") && !args.includes("--no-renames")
        ? done({ code: 128, stderr: "fatal: unable to read abc\n" })
        : undefined;
    const s = await snapshot(
      "widgets",
      fake({ address: GITHUB, answer: failing }).exec,
    );
    assertEquals([s.problem, s.untracked], [null, 1]);
  });
});

Deno.test("a status that fails both times is said to be unreadable", async () => {
  await inWorld(async () => {
    const s = await snapshot(
      "widgets",
      fake({
        answer: (args) =>
          args.includes("status")
            ? done({ code: 128, stderr: "fatal: unable to read abc\n" })
            : undefined,
      }).exec,
    );
    assertEquals(s.text, "Git can't read ~/dev/widgets: unable to read abc");
  });
});

Deno.test("counts in a shallow clone say they may be wrong", async () => {
  await inWorld(async (world) => {
    const { home, remote } = world;
    await commitOnRemote(world, "x");
    await git(
      home,
      "clone",
      "-q",
      "--depth=1",
      `file://${remote}`,
      `${home}/dev/shallow`,
    );
    await commit(`${home}/dev/shallow`, "mine", "Mine");
    const s = await snapshot("shallow");
    assertEquals(s.standing?.shallow, true);
    assertEquals(
      standing(s),
      "Ahead of origin/main on GitHub by 1 (shallow clone, may be wrong)",
    );
  });
});

Deno.test("AC3: a branch with no upstream is reported as having none", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "checkout", "-q", "-b", "mine", "--no-track");
    const { exec, calls } = fake({ address: GITHUB });
    const s = await snapshot("widgets", exec);
    assertEquals(s.standing, {
      state: "none",
      upstream: null,
      onGitHub: false,
      sha: null,
      ahead: null,
      behind: null,
      shallow: false,
      problem: null,
    });
    assertEquals(standing(s), "No upstream");
    assertEquals(calls.some((c) => c.args.includes("ls-remote")), false);
    // The repository is still the checkout's, by its origin.
    assertEquals(s.github?.repository, "acme/widgets");
  });
});

Deno.test("AC3: an upstream that is a local branch is none on GitHub", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "checkout", "-q", "-b", "mine", "--track", "main");
    const s = await snapshot();
    assertEquals(s.standing?.state, "none");
    assertEquals(standing(s), "No upstream, only the local branch main");
  });
});

Deno.test("AC3: an upstream branch deleted on the remote is no longer there", async () => {
  await inWorld(async ({ checkout, remote }) => {
    await git(remote, "branch", "old", "main");
    await git(checkout, "fetch", "-q");
    await git(checkout, "checkout", "-q", "-b", "old", "origin/old");
    await git(remote, "branch", "-D", "old");
    const s = await snapshot();
    assertEquals(s.standing?.state, "gone");
    assertEquals(
      standing(s),
      "The upstream branch origin/old is no longer on GitHub",
    );
  });
});

Deno.test("PR1-1: a remote that isn't on GitHub is not said to be", async () => {
  await inWorld(async ({ checkout }) => {
    const s = await snapshot("widgets", fake().exec);
    assertEquals(s.standing?.onGitHub, false);
    assertEquals(standing(s), "Same as origin/main");
    assertEquals(s.github, {
      repository: null,
      pullRequests: null,
      issues: null,
      issuesEnabled: null,
      problem: "no remote on github.com",
    });
    assertEquals(
      s.text.split("\n")[3],
      "Open pull requests and issues: unavailable, no remote on github.com",
    );
    await git(checkout, "remote", "remove", "origin");
    const alone = await snapshot("widgets", fake().exec);
    assertEquals(alone.github?.problem, "no remote on github.com");
  });
});

Deno.test("PR1-2: a branch that follows an address, not a named remote, is compared and counted", async () => {
  await inWorld(async ({ checkout, remote }) => {
    await git(checkout, "config", "branch.main.remote", remote);
    let s = await snapshot("widgets", fake().exec);
    assertEquals(
      standing(s),
      `Same as main of ${remote.replace(/^.*\/(?=[^/]*$)/, "~/")}`,
    );
    assertEquals(s.standing?.state, "same");

    const secret = withLogin("user:hunter2", "github.com/acme/fork.git");
    await git(checkout, "config", "branch.main.remote", secret);
    const sha = (await git(checkout, "rev-parse", "HEAD")).trim();
    const { exec, calls } = fake({
      answer: (args) =>
        args.includes("ls-remote")
          ? done({ stdout: `${sha}\trefs/heads/main\n` })
          : undefined,
    });
    s = await snapshot("widgets", exec);
    assertEquals(standing(s), "Same as main of acme/fork on GitHub");
    assertEquals(s.github?.repository, "acme/fork");
    assertEquals(JSON.stringify(s).includes("hunter2"), false);
    // git itself still gets the address as it is set.
    assert(
      calls.some((c) =>
        c.args.includes("ls-remote") && c.args.includes(secret)
      ),
    );
  });
});

Deno.test("PR1-2: an address git has its own settings for is still an address, and its login is not kept", async () => {
  await inWorld(async ({ checkout, remote }) => {
    // git writes this down itself after a partial fetch from an address.
    const secret = withLogin("user:hunter2", "example.invalid/a/b.git");
    for (
      const [address, label] of [
        [secret, "main of https://example.invalid/a/b.git"],
        [remote, `main of ${remote.replace(/^.*\/(?=[^/]*$)/, "~/")}`],
      ]
    ) {
      await git(checkout, "config", "branch.main.remote", address);
      await git(checkout, "config", `remote.${address}.promisor`, "true");
      const { exec } = fake({
        answer: (args) => args.includes("ls-remote") ? done() : undefined,
      });
      const s = await snapshot("widgets", exec);
      assertEquals(s.standing?.upstream, label);
      assertEquals(JSON.stringify(s).includes("hunter2"), false);
    }
  });
});

Deno.test("an upstream git itself doesn't follow is none, not a branch that is gone", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "config", "branch.main.merge", "main");
    assertEquals(standing(await snapshot()), "No upstream");
  });
});

Deno.test("an upstream setting that can't be read is not taken for no upstream", async () => {
  await inWorld(async () => {
    const s = await snapshot(
      "widgets",
      fake({
        address: GITHUB,
        answer: (args) =>
          args.includes("branch.main.merge")
            ? done({ code: -1, failure: "timeout" })
            : undefined,
      }).exec,
    );
    assertEquals(s.standing?.state, "unreadable");
    assertEquals(standing(s), "The upstream can't be read: it took too long");
    assertEquals(s.github?.pullRequests, 1);
  });
});

Deno.test("a file named as the head's commit doesn't hide its subject", async () => {
  await inWorld(async ({ checkout }) => {
    const sha = (await git(checkout, "rev-parse", "HEAD")).trim();
    await Deno.writeTextFile(`${checkout}/${sha}`, "");
    assertEquals((await snapshot()).head?.subject, "First commit");
  });
});

Deno.test("the counted repository is the upstream's, else origin, else the only remote", async () => {
  await inWorld(async ({ checkout }) => {
    const addresses: Record<string, string> = {
      origin: "git@github.com:acme/origin.git",
      parent: "git@github.com:acme/parent.git",
    };
    const using = () =>
      fake({
        answer: (args) => {
          const remote = args.at(-1)!;
          if (args.includes("get-url") && addresses[remote]) {
            return done({ stdout: `${addresses[remote]}\n` });
          }
        },
      }).exec;
    const counted = async () =>
      (await snapshot("widgets", using())).github?.repository;
    await git(checkout, "remote", "add", "parent", "/nowhere");
    assertEquals(await counted(), "acme/origin");
    await git(checkout, "config", "branch.main.remote", "parent");
    assertEquals(await counted(), "acme/parent");
    await git(checkout, "checkout", "-q", "-b", "mine", "--no-track");
    assertEquals(await counted(), "acme/origin");
    await git(checkout, "remote", "remove", "origin");
    delete addresses.origin;
    assertEquals(await counted(), "acme/parent");
    await git(checkout, "remote", "add", "third", "/nowhere");
    assertEquals(await counted(), null);
  });
});

Deno.test("AC4: a folder that isn't a checkout gives no items, so the recipe's own answer", async () => {
  await inWorld(async ({ root }) => {
    await Deno.mkdir(`${root}/plain`);
    for (const checkout of ["plain", "nowhere", ".."]) {
      const { exec, calls } = fake();
      assertEquals(await run({ checkout }, SETTINGS, exec), []);
      assertEquals(calls.some((c) => c.program === "gh"), false);
    }
  });
});

Deno.test("PR1-4: a checkout git can't read is one line that says why, and no failed run", async () => {
  await inWorld(async ({ checkout }) => {
    await Deno.writeTextFile(`${checkout}/.git/config`, "[core\n");
    const s = await snapshot("widgets", exec);
    assertEquals(
      s.text,
      "Git can't read ~/dev/widgets: bad config line 1 in file .git/config",
    );
    assertEquals([s.clean, s.standing, s.github], [null, null, null]);
  });
});

/** Every file under a folder with its bytes and the time it was changed. */
async function everyFile(folder: string): Promise<Record<string, string>> {
  const seen: Record<string, string> = {};
  for await (const { name, isDirectory } of Deno.readDir(folder)) {
    const path = `${folder}/${name}`;
    if (isDirectory) Object.assign(seen, await everyFile(path));
    else {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        await Deno.readFile(path),
      );
      seen[path] = `${(await Deno.stat(path)).mtime?.getTime()} ${
        new Uint8Array(digest).toHex()
      }`;
    }
  }
  return seen;
}

Deno.test("AC5: a run changes nothing in the checkout, where a plain git status does", async () => {
  await inWorld(async (world) => {
    const { checkout } = world;
    await commit(checkout, "mine", "Mine");
    await Deno.writeTextFile(`${checkout}/new`, "");
    await commitOnRemote(world, "x");
    // Same bytes, new time: git status would write that down in the index.
    const later = new Date(Date.now() - 60_000);
    await Deno.utime(`${checkout}/a.ts`, later, later);
    const quiet = [
      ["--no-optional-locks", "for-each-ref"],
      ["--no-optional-locks", "status", "--porcelain=v2", "--branch"],
    ];
    const state = async () => ({
      files: await everyFile(checkout),
      git: await Promise.all(quiet.map((args) => git(checkout, ...args))),
    });
    const before = await state();
    await snapshot();
    assertEquals(await state(), before);
    await git(checkout, "status");
    assert(
      (await everyFile(checkout))[`${checkout}/.git/index`] !==
        before.files[`${checkout}/.git/index`],
    );
  });
});

Deno.test("AC5: every git command is one that only reads", async () => {
  await inWorld(async (world) => {
    await commitOnRemote(world, "x");
    await git(world.checkout, "fetch", "-q");
    const { exec, calls } = fake({ address: GITHUB });
    await snapshot("widgets", exec);
    const reading = [
      "rev-parse --is-inside-work-tree",
      "rev-parse --is-shallow-repository",
      "status --porcelain=v2",
      "log -1",
      "worktree list",
      "config --get-all",
      "remote get-url",
      "ls-remote --",
      "cat-file -e",
      "rev-list --left-right",
    ];
    const seen = new Set<string>();
    for (const { program, args } of calls) {
      if (program !== "git") continue;
      assertEquals(args.slice(0, 4), [
        "-C",
        world.checkout,
        "-c",
        "core.fsmonitor=false",
      ]);
      seen.add(
        args.slice(4).filter((a) => a !== "--no-lazy-fetch").slice(0, 2)
          .join(" "),
      );
    }
    assertEquals([...seen].sort(), reading.sort());
  });
});

Deno.test("a remote that can't be read says why, without a login, and the rest is answered", async () => {
  await inWorld(async () => {
    for (
      const [said, reason] of [
        [
          done({
            code: 128,
            stderr: `fatal: unable to access '${
              withLogin("hunter2", "github.com/acme/widgets.git/")
            }': Could not resolve host: github.com\n`,
          }),
          "unable to access 'https://github.com/acme/widgets.git/': Could not resolve host: github.com",
        ],
        [done({ failure: "timeout" }), "it took too long"],
      ] as const
    ) {
      const s = await snapshot(
        "widgets",
        fake({
          address: withLogin("hunter2", "github.com/acme/widgets.git"),
          answer: (args) => args.includes("ls-remote") ? said : undefined,
        }).exec,
      );
      assertEquals(
        standing(s),
        `origin/main on GitHub can't be read: ${reason}`,
      );
      assertEquals([s.standing?.state, s.standing?.problem], [
        "unreadable",
        reason,
      ]);
      assertEquals([s.clean, s.github?.pullRequests], [true, 1]);
      assertEquals(JSON.stringify(s).includes("hunter2"), false);
    }
  });
});

Deno.test("counts that are unavailable say why, and the rest is answered", async () => {
  await inWorld(async () => {
    const s = await snapshot(
      "widgets",
      fake({ address: GITHUB, gh: done({ failure: "missing" }) }).exec,
    );
    assertEquals(
      s.text.split("\n").slice(2, 5),
      [
        "Same as origin/main on GitHub",
        "acme/widgets on GitHub: open pull requests and issues unavailable, gh isn't installed",
        "Clean",
      ],
    );
  });
});

Deno.test("each run is stored as one result", async () => {
  await inWorld(async () => {
    const written: unknown[] = [];
    const logged: string[] = [];
    await model.methods.run.execute({ checkout: "nowhere" }, {
      globalArgs: SETTINGS,
      logger: {
        info: (text, values) => {
          logged.push(
            text.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name])),
          );
        },
      },
      writeResource: (specName, name, data) => {
        written.push([specName, name, data.items]);
        return Promise.resolve({ name });
      },
    });
    assertEquals(written, [["result", "result", []]]);
    assertEquals(logged, [
      "Reading the checkout nowhere",
      "Stored the result: 0 snapshots",
    ]);
    assertEquals(model.resources.result.garbageCollection, 200);
  });
});
