/**
 * Tests of which folder is meant, and whether it is a git checkout.
 *
 * @module
 */
import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { findCheckout } from "./_lib/checkout.ts";
import { exec } from "./_lib/exec.ts";
import { git, inHome, inWorld } from "./_lib/testing.ts";

const find = (checkout: string, root = "~/dev") =>
  findCheckout(checkout, root, exec);

Deno.test("a name under the root, a full path and a ~ path find the same checkout", async () => {
  await inWorld(async ({ checkout, root }) => {
    const found = { path: checkout, problem: null };
    assertEquals(await find("widgets"), found);
    assertEquals(await find("widgets", root), found);
    assertEquals(await find("widgets", `${root}/`), found);
    assertEquals(await find(checkout), found);
    assertEquals(await find(`${checkout}/`), found);
    assertEquals(await find("~/dev/widgets"), found);
  });
});

Deno.test("a linked worktree and a link to a checkout are checkouts", async () => {
  await inWorld(async ({ checkout, root }) => {
    await git(checkout, "worktree", "add", "-q", "-b", "fix", `${root}/fix`);
    await Deno.symlink(checkout, `${root}/link`);
    assertEquals(await find("fix"), { path: `${root}/fix`, problem: null });
    assertEquals(await find("link"), { path: `${root}/link`, problem: null });
  });
});

Deno.test("AC4: anything else is not a checkout", async () => {
  await inWorld(async ({ checkout, root, remote }) => {
    await Deno.mkdir(`${root}/plain`);
    await Deno.mkdir(`${checkout}/sub`);
    await Deno.writeTextFile(`${root}/file`, "");
    for (
      const name of [
        "nowhere",
        "plain",
        "file",
        ".",
        "..",
        "widgets/sub",
        "a/b",
        "../dev/widgets",
        `${checkout}/sub`,
        `${checkout}/.git`,
        remote,
        "~",
        "-C",
        "wid\0gets",
      ]
    ) assertEquals(await find(name), null, name);
  });
});

Deno.test("a repo set to have no files checked out is not a checkout", async () => {
  await inWorld(async ({ checkout }) => {
    await git(checkout, "config", "core.bare", "true");
    assertEquals(await find("widgets"), null);
  });
});

Deno.test("PR1-4: a checkout git can't read is found, with the reason", async () => {
  await inWorld(async ({ checkout }) => {
    await Deno.writeTextFile(`${checkout}/.git/config`, "[core\n");
    assertEquals(await find("widgets"), {
      path: checkout,
      problem: "bad config line 1 in file .git/config",
    });
  });
});

Deno.test("PR1-5: a damaged checkout inside another repo is not hidden by that repo", async () => {
  await inWorld(async ({ checkout }) => {
    const inner = `${checkout}/inner`;
    await Deno.mkdir(inner);
    await git(inner, "init", "-q");
    await Deno.writeTextFile(`${inner}/.git/HEAD`, "");
    assertEquals(await find(inner), {
      path: inner,
      problem: "its .git is damaged",
    });
  });
});

Deno.test("an empty .git folder on its own is a damaged checkout too", async () => {
  await inHome(async (home) => {
    await Deno.mkdir(`${home}/dev/empty/.git`, { recursive: true });
    assertEquals((await find("empty"))?.path, `${home}/dev/empty`);
    assertEquals(typeof (await find("empty"))?.problem, "string");
  });
});

Deno.test("a folder that can't be opened is not said to be no checkout", async () => {
  await inWorld(async ({ checkout }) => {
    await Deno.chmod(checkout, 0);
    try {
      const found = await find("widgets");
      assertEquals(found?.path, checkout);
      assertEquals(found?.problem?.endsWith("Permission denied"), true);
    } finally {
      await Deno.chmod(checkout, 0o755);
    }
  });
});

Deno.test("a root that isn't a full path, or isn't there, fails and names the setting", async () => {
  await inWorld(async ({ checkout }) => {
    await assertRejects(() => find("widgets", "dev"), Error, "root");
    await assertRejects(() => find("widgets", "~/gone"), Error, "root");
    // A full path doesn't use the root.
    assertEquals((await find(checkout, "~/gone"))?.path, checkout);
  });
});
