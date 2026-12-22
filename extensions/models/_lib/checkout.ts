/**
 * Which folder is meant, and whether it is a git checkout.
 *
 * @module
 */
import { type Exec, LOCAL_MS, reasonOf } from "./exec.ts";

/** A checkout, with why git can't read it when it can't. */
export interface Found {
  path: string;
  problem: string | null;
}

/** The home folder, or nothing when there is none. */
export function homeFolder(): string {
  return (Deno.env.get("HOME") ?? "").replace(/\/+$/, "");
}

/** A path as a person writes it, with the home folder as ~. */
export function withTilde(path: string): string {
  const home = homeFolder();
  return home && (path === home || path.startsWith(`${home}/`))
    ? `~${path.slice(home.length)}`
    : path;
}

/** A full path from one that starts with / or ~/, or null for any other text. */
function fullPath(text: string): string | null {
  const path = text === "~" || text.startsWith("~/")
    ? homeFolder() + text.slice(1)
    : text;
  if (!path.startsWith("/")) return null;
  return path.replace(/\/+$/, "") || "/";
}

/** Arguments that run a git command in a checkout without changing it. */
export function gitIn(path: string, ...args: string[]): string[] {
  return ["-C", path, "-c", "core.fsmonitor=false", ...args];
}

/**
 * Whether something is, or may be, at a path: a link counts, wherever it leads,
 * and so does a folder that can't be looked into.
 */
async function mayExist(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch (error) {
    return !(error instanceof Deno.errors.NotFound);
  }
}

/** The folder a name or a full path means; null for text that is neither. */
async function folderOf(
  checkout: string,
  root: string,
): Promise<string | null> {
  if (checkout.includes("\0")) return null;
  const path = fullPath(checkout);
  if (path !== null) return path;
  if (checkout.includes("/") || ["~", ".", ".."].includes(checkout)) {
    return null;
  }
  const folder = fullPath(root);
  if (folder === null) {
    throw new Error(
      `root: ${root} isn't a full path; start it with / or ~/`,
    );
  }
  try {
    if (!(await Deno.stat(folder)).isDirectory) throw new Error("not a folder");
  } catch (error) {
    throw new Error(
      `root: can't read ${root}: ${
        error instanceof Error ? error.message : error
      }`,
    );
  }
  return `${folder === "/" ? "" : folder}/${checkout}`;
}

/**
 * The checkout a name under `root`, or a full path, means. Null when there is
 * none: no such folder, or a folder that isn't the top of a checkout.
 */
export async function findCheckout(
  checkout: string,
  root: string,
  exec: Exec,
): Promise<Found | null> {
  const path = await folderOf(checkout, root);
  if (path === null) return null;
  try {
    if (!(await Deno.stat(path)).isDirectory) return null;
  } catch {
    return null;
  }
  const asked = await exec(
    "git",
    gitIn(path, "rev-parse", "--is-inside-work-tree", "--show-prefix"),
    LOCAL_MS,
  );
  if (asked.failure === "missing") throw new Error("git isn't installed");
  const [inside, prefix] = asked.stdout.split("\n");
  if (asked.code === 0) {
    if (inside !== "true") return null;
    if (prefix === "") return { path, problem: null };
  }
  // git looks for a repo in the parents too, so a damaged one of the folder's
  // own can go without a word.
  if (!await mayExist(`${path}/.git`)) return null;
  return {
    path,
    problem: asked.code === 0 ? "its .git is damaged" : reasonOf(asked),
  };
}
