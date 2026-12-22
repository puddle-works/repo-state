/**
 * Tests of how git and gh are run.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { childEnv, exec, reasonOf, withoutLogin } from "./_lib/exec.ts";
import { done, git, inWorld, withLogin } from "./_lib/testing.ts";

Deno.test("a command gives its exit code and what it printed", async () => {
  const good = await exec("git", ["--version"], 5000);
  assertEquals([good.code, good.stderr, good.failure], [0, "", null]);
  assert(good.stdout.startsWith("git version "));
  const bad = await exec("git", ["no-such-command"], 5000);
  assert(bad.code !== 0);
  assert(bad.stderr.includes("no-such-command"));
});

Deno.test("a command that hangs ends at its limit, even when a child of it holds the pipe", async () => {
  const started = performance.now();
  const hung = await exec(
    "git",
    ["-c", "alias.hang=!sleep 4 & sleep 4", "hang"],
    300,
  );
  assertEquals(hung.failure, "timeout");
  assert(performance.now() - started < 2500);
});

Deno.test("a command that is stopped leaves none of its children running", async () => {
  const folder = await Deno.makeTempDir();
  try {
    // Two children, one of which won't end when asked to.
    const child = (name: string, first = "") =>
      `(${first} touch ${folder}/${name}.started; sleep 2; touch ${folder}/${name}.left) &`;
    const { failure } = await exec("git", [
      "-c",
      `alias.hang=!${child("plain")} ${
        child("stubborn", "trap '' TERM;")
      } wait`,
      "hang",
    ], 800);
    assertEquals(failure, "timeout");
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const names = [...Deno.readDirSync(folder)].map((f) => f.name).sort();
    assertEquals(names, ["plain.started", "stubborn.started"]);
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});

Deno.test("a program that isn't installed is said to be missing", async () => {
  const path = Deno.env.get("PATH")!;
  const empty = await Deno.makeTempDir();
  Deno.env.set("PATH", empty);
  try {
    assertEquals((await exec("git", ["--version"], 5000)).failure, "missing");
  } finally {
    Deno.env.set("PATH", path);
    await Deno.remove(empty);
  }
});

Deno.test("git's repository variables are not passed on, and its reading settings are", () => {
  const env = childEnv({
    HOME: "/h",
    PATH: "/bin",
    SSH_AUTH_SOCK: "/s",
    GIT_DIR: "/elsewhere",
    GIT_WORK_TREE: "/elsewhere",
    GIT_INDEX_FILE: "/elsewhere",
    GIT_CONFIG_PARAMETERS: "'a.b=c'",
    GIT_SSH_COMMAND: "ssh -i k",
    // Either would put colour codes in gh's JSON.
    GH_FORCE_TTY: "100%",
    CLICOLOR_FORCE: "1",
  });
  assertEquals(env, {
    HOME: "/h",
    PATH: "/bin",
    SSH_AUTH_SOCK: "/s",
    GIT_SSH_COMMAND: "ssh -i k",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    LC_ALL: "C",
  });
});

Deno.test("GIT_DIR set to another repo doesn't change which repo is read", async () => {
  await inWorld(async ({ checkout, remote }) => {
    await git(checkout, "checkout", "-q", "-b", "mine");
    Deno.env.set("GIT_DIR", remote);
    try {
      const { stdout } = await exec(
        "git",
        ["-C", checkout, "branch", "--show-current"],
        5000,
      );
      assertEquals(stdout, "mine\n");
    } finally {
      Deno.env.delete("GIT_DIR");
    }
  });
});

Deno.test("a login in an address is removed", () => {
  for (
    const [text, clean] of [
      [
        withLogin("user:secret", "github.com/a/b.git"),
        "https://github.com/a/b.git",
      ],
      [withLogin("secret", "github.com/a/b"), "https://github.com/a/b"],
      [withLogin("u:p\u0040ss", "host/a"), "https://host/a"],
      [
        "fatal: unable to access 'https://t0k@h/a/': no, see https://x@y/z",
        "fatal: unable to access 'https://h/a/': no, see https://y/z",
      ],
      [withLogin("u:pa/ss", "host/a"), "https://host/a"],
      [withLogin("u:p\u0040ss/x", "host/a"), "https://host/a"],
      [withLogin("u:pa'ss", "host/a"), "https://host/a"],
      [withLogin("u:p?ss", "host/a"), "https://host/a"],
      [`'${withLogin("u:pa/ss", "host/a")}': no`, "'https://host/a': no"],
      ["https://host:8443/p@q", "https://host:8443/p@q"],
      ["https://[::1]:8443/p@q", "https://[::1]:8443/p@q"],
      ["https://github.com/a/b?token=secret", "https://github.com/a/b"],
      ["git@github.com:a/b.git", "git@github.com:a/b.git"],
      ["mail a@b.c or https://h/p@q", "mail a@b.c or https://h/p@q"],
    ]
  ) assertEquals(withoutLogin(text), clean);
});

Deno.test("a reason is git's own, on one line, without its prefix or a login", () => {
  const said = (stderr: string) => reasonOf(done({ code: 128, stderr }));
  assertEquals(
    said("warning: x\nfatal: repository 'https://s@h/a/' not found\n"),
    "repository 'https://h/a/' not found",
  );
  assertEquals(
    said(
      "git@h: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
    ),
    "Could not read from remote repository.",
  );
  assertEquals(said("error: one\nerror: two\n"), "one");
  assertEquals(said("odd \u202e\u0007words\n"), "odd words");
  assertEquals(said(""), "exit code 128");
  assertEquals(said("x".repeat(500)).length, 200);
  assertEquals(reasonOf(done({ failure: "timeout" })), "it took too long");
  assertEquals(reasonOf(done({ failure: "missing" })), "it isn't installed");
});
