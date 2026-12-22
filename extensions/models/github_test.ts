/**
 * Tests of the open pull request and issue counts.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { countOpen, repositoryOf } from "./_lib/github.ts";
import { counts, done, fake, withLogin } from "./_lib/testing.ts";

Deno.test("each form of a github.com address gives the repository", () => {
  for (
    const address of [
      "https://github.com/acme/widgets.git",
      "https://github.com/acme/widgets",
      "https://github.com/acme/widgets/",
      withLogin("user:secret", "github.com/acme/widgets.git"),
      "http://www.github.com/acme/widgets",
      "HTTPS://GitHub.com/acme/widgets.git",
      "git://github.com/acme/widgets.git",
      "git@github.com:acme/widgets.git",
      "github.com:acme/widgets",
      "ssh://git@github.com/acme/widgets.git",
      "ssh://git@github.com:22/acme/widgets",
      "ssh://git@ssh.github.com:443/acme/widgets.git",
    ]
  ) assertEquals(repositoryOf(address), "acme/widgets", address);
  assertEquals(repositoryOf("git@github.com:a-b/c.d_e.git"), "a-b/c.d_e");
});

Deno.test("an address that isn't a repository on github.com gives none", () => {
  for (
    const address of [
      "",
      "/tmp/remote.git",
      "https://gitlab.com/acme/widgets.git",
      "https://github.com.example.org/acme/widgets",
      "https://notgithub.com/acme/widgets",
      "https://example.org/github.com/acme/widgets",
      "https://github.com@example.org/acme/widgets",
      "https://example.org/?x=https://github.com/acme/widgets",
      "https://github.com/acme",
      "https://github.com/acme/widgets/pulls",
      "git@github.com.example.org:acme/widgets.git",
      "git@example.org:github.com:acme/widgets.git",
    ]
  ) assertEquals(repositoryOf(address), null, address);
});

Deno.test("the open totals are read with one query, from github.com by name (PR1-3)", async () => {
  const { exec, calls } = fake({ gh: counts(3, 12) });
  assertEquals(await countOpen("acme/widgets", exec), {
    repository: "acme/widgets",
    pullRequests: 3,
    issues: 12,
    issuesEnabled: true,
    problem: null,
  });
  assertEquals(calls.length, 1);
  assertEquals(calls[0].program, "gh");
  assertEquals(calls[0].args.slice(0, 4), [
    "api",
    "--hostname",
    "github.com",
    "graphql",
  ]);
  assertEquals(calls[0].args.slice(-4), [
    "-f",
    "owner=acme",
    "-f",
    "name=widgets",
  ]);
  assertEquals(calls[0].args.join(" ").includes("mutation"), false);
});

Deno.test("issues turned off are said to be", async () => {
  const { exec } = fake({ gh: counts(3, 0, false) });
  assertEquals((await countOpen("acme/widgets", exec)).issuesEnabled, false);
});

Deno.test("counts that can't be read are unavailable, each with its reason", async () => {
  for (
    const [gh, problem] of [
      [done({ failure: "missing" }), "gh isn't installed"],
      [done({ failure: "timeout" }), "GitHub took too long"],
      [
        done({ code: 4, stderr: "To get started with GitHub CLI, run:" }),
        "gh isn't signed in",
      ],
      [
        done({ code: 1, stderr: "gh: Bad credentials (HTTP 401)\n" }),
        "GitHub refused gh's sign-in",
      ],
      [
        done({
          code: 1,
          stdout: '{"data":{"repository":null}}',
          stderr:
            "gh: Could not resolve to a Repository with the name 'acme/widgets'.\n",
        }),
        "it isn't there, or gh's sign-in can't see it",
      ],
      [
        done({ code: 1, stderr: "error connecting to api.github.com\n" }),
        "error connecting to api.github.com",
      ],
      [done({ stdout: "not JSON" }), "gh gave an answer that can't be read"],
      [done({ stdout: "{}" }), "gh gave an answer that can't be read"],
    ] as const
  ) {
    assertEquals(await countOpen("acme/widgets", fake({ gh }).exec), {
      repository: "acme/widgets",
      pullRequests: null,
      issues: null,
      issuesEnabled: null,
      problem,
    });
  }
});
