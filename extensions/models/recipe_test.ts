/**
 * Tests of the recipe: what it answers, what it leaves alone and the name it
 * passes on.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { parse } from "jsr:@std/yaml@1.0.10";

const read = async (name: string) =>
  parse(await Deno.readTextFile(new URL(`../../${name}`, import.meta.url)));
const recipe = await read("workflows/workflow-repo-state-recipe.yaml") as {
  tags: { puddlerouterRecipe: string };
  jobs: Array<{ steps: Array<{ task: Record<string, unknown> }> }>;
};
const tag = JSON.parse(recipe.tags.puddlerouterRecipe);
// As the recipe engine compiles it: the whole turn, in any letter case.
const pattern = new RegExp(`^(?:${tag.pattern})$`, "i");
const nameIn = (text: string) => pattern.exec(text)?.[1] ?? null;

Deno.test("both agreed phrases, with and without closing punctuation", () => {
  for (const name of ["builder-workbench", "puddleworks-desk"]) {
    for (const end of ["", ".", "...", "?", "!", " ?", "?!"]) {
      assertEquals(nameIn(`state of ${name}${end}`), name, end);
    }
  }
});

Deno.test("any letter case, and names with dots, underscores and digits", () => {
  assertEquals(nameIn("State Of My_Repo.v2"), "My_Repo.v2");
  assertEquals(nameIn("state of .dotfiles"), ".dotfiles");
});

Deno.test("other sentences are left alone", () => {
  for (
    const text of [
      "state of",
      "state of ",
      "state of the art",
      "state of ..",
      "state of a/b",
      "state of ~/dev/widgets",
      "what is the state of widgets",
      "status of widgets",
      "state of widgets please",
      "the state of widgets",
    ]
  ) assertEquals(nameIn(text), null, text);
});

Deno.test("the recipe shows the answer's text, and the agreed empty answer", () => {
  assertEquals(tag.id, "repo-state");
  assertEquals(tag.extension, "@puddleworks/repo-state");
  assertEquals(tag.dataName, "result");
  assertEquals(tag.each, { path: "items", line: "{text}" });
  assertEquals(tag.template, "{lines}");
  assertEquals(tag.empty, "That is not a git checkout.");
  assertEquals(tag.inputs, { checkout: { capture: 1, as: "word" } });
  assertEquals(tag.source.version, 1);
  const tasks = recipe.jobs.flatMap((j) => j.steps.map((s) => s.task));
  assertEquals(tasks, [{
    type: "model_method",
    modelIdOrName: "repo-state-model",
    methodName: "run",
    inputs: { checkout: "${{ inputs.checkout }}" },
  }]);
});

Deno.test("the manifest offers the recipe, as one that only reads", async () => {
  const manifest = await read("manifest.yaml") as Record<string, string[]>;
  assertEquals(manifest.labels, ["puddlerouter-recipe", "effects-read"]);
  assertEquals(manifest.workflows, [
    "workflow-repo-state.yaml",
    "workflow-repo-state-recipe.yaml",
  ]);
});
