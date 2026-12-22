/**
 * Running git and gh, the only two programs this extension starts, so that
 * nothing they do can change the checkout.
 *
 * @module
 */

/** A finished command, or why there is none. */
export interface Done {
  code: number;
  stdout: string;
  stderr: string;
  /** Null when the program ran and ended by itself. */
  failure: null | "timeout" | "missing";
}

/** Runs one program with a time limit. Tests pass a stand-in. */
export type Exec = (
  program: "git" | "gh",
  args: string[],
  timeoutMs: number,
) => Promise<Done>;

/** How long a command that only reads this computer may take. */
export const LOCAL_MS = 30_000;
/** How long a command that asks another computer may take. */
export const NETWORK_MS = 5_000;

/** The variables that point git at a repository: `git rev-parse --local-env-vars`. */
const REPOSITORY_VARIABLES = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
]);

/** Either makes gh put colour codes in its JSON. */
const COLOUR_VARIABLES = new Set(["CLICOLOR_FORCE", "GH_FORCE_TTY"]);

/** The environment a command gets: the user's, made safe for reading. */
export function childEnv(
  user: Record<string, string>,
): Record<string, string> {
  const kept = Object.entries(user).filter(([name]) =>
    !REPOSITORY_VARIABLES.has(name) && !COLOUR_VARIABLES.has(name)
  );
  return {
    ...Object.fromEntries(kept),
    // Without this, git status may rewrite the index.
    GIT_OPTIONAL_LOCKS: "0",
    // Without this, looking for a commit in a partial clone fetches it.
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    LC_ALL: "C",
  };
}

/** Everything a stream gives, until it ends or `stop` is called. */
function collect(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const text = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return await new Blob(chunks).text();
      chunks.push(value);
    }
  })();
  return { text, stop: () => reader.cancel() };
}

/** Run a program with no input, and stop it at its limit. */
export const exec: Exec = async (program, args, timeoutMs) => {
  const none = { code: -1, stdout: "", stderr: "" };
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(program, {
      args,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      clearEnv: true,
      env: childEnv(Deno.env.toObject()),
      // In a process group of its own, so that its children can be stopped too.
      detached: true,
    }).spawn();
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return { ...none, failure: "missing" };
    }
    throw error;
  }
  const out = collect(child.stdout);
  const err = collect(child.stderr);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const ended = await Promise.race([
    Promise.all([child.status, out.text, err.text]),
    limit,
  ]);
  clearTimeout(timer);
  if (ended) {
    const [{ code }, stdout, stderr] = ended;
    return { code, stdout, stderr, failure: null };
  }
  // A child of the program may hold the pipes open, so they are let go of
  // rather than waited for. The program can end before its children do, so the
  // whole group is asked to end, and what is left of it is then made to.
  await Promise.all([out.stop(), err.stop()]);
  stopGroup(child.pid, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 300));
  stopGroup(child.pid, "SIGKILL");
  await child.status;
  return { ...none, failure: "timeout" };
};

/** Signal a program started here and every child in its process group. */
function stopGroup(pid: number, signal: Deno.Signal): void {
  try {
    Deno.kill(-pid, signal);
  } catch (error) {
    // None of them is left.
    if (error instanceof Deno.errors.NotCapable) throw error;
  }
}

/** Text on one line: no control or bidirectional characters, cut at a length. */
export function oneLine(text: string, limit = 200): string {
  const line = text.replace(/\s+/g, " ")
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "")
    .trim();
  const letters = [...line];
  return letters.length <= limit
    ? line
    : `${letters.slice(0, limit - 1).join("")}…`;
}

/** Text with any login or query taken out of the addresses in it. */
export function withoutLogin(text: string): string {
  return text.replace(
    /([a-z][a-z0-9+.-]*:\/\/)(\S*)/gi,
    (_whole, scheme: string, rest: string) => {
      // A password can hold a slash that should have been escaped. So unless
      // the first part is only a host, all up to the last @ may be a login.
      const host = rest.split("/", 1)[0];
      const only = /^(?:\[[^\]@]*\]|[^:@]*)(?::\d*)?['">]*$/.test(host);
      return scheme +
        (only ? rest : rest.slice(rest.lastIndexOf("@") + 1))
          .replace(/\?[^'">]*/, "");
    },
  );
}

/** Why a command gave no answer, in its own words, on one line. */
export function reasonOf({ code, stderr, failure }: Done): string {
  if (failure === "timeout") return "it took too long";
  if (failure === "missing") return "it isn't installed";
  const lines = stderr.split("\n").filter((line) => line.trim() !== "");
  const line = lines.find((l) => l.startsWith("fatal: ")) ??
    lines.find((l) => l.startsWith("error: ")) ?? lines.at(-1) ?? "";
  return oneLine(withoutLogin(line.replace(/^(?:fatal|error|gh): /, ""))) ||
    `exit code ${code}`;
}
