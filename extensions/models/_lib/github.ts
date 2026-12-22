/**
 * The open pull request and issue counts of a repository on github.com.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { type Done, type Exec, NETWORK_MS, reasonOf } from "./exec.ts";

/** The counts, or why there are none. */
export const GitHubSchema = z.object({
  repository: z.string().nullable().describe(
    "owner/name on github.com; null when the checkout has no remote there",
  ),
  pullRequests: z.number().int().nullable().describe("Open pull requests"),
  issues: z.number().int().nullable().describe(
    "Open issues, without pull requests",
  ),
  issuesEnabled: z.boolean().nullable(),
  problem: z.string().nullable().describe(
    "Why the counts are unavailable; null when they are here",
  ),
});
/** The counts, or why there are none. */
export type GitHub = z.infer<typeof GitHubSchema>;

/** Addresses on github.com: with a scheme, and as ssh's own host:path. */
const ADDRESSES = [
  /^(?:https?|git):\/\/(?:[^/\s]*@)?(?:www\.)?github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
  /^ssh:\/\/(?:[^/\s]*@)?(?:ssh\.)?github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
  /^(?:[^/:@\s]+@)?github\.com:\/?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i,
];

/** The owner/name an address on github.com is for; null for any other address. */
export function repositoryOf(address: string): string | null {
  for (const pattern of ADDRESSES) {
    const match = pattern.exec(address);
    if (match) return `${match[1]}/${match[2]}`;
  }
  return null;
}

const QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    hasIssuesEnabled
    pullRequests(states: OPEN) { totalCount }
    issues(states: OPEN) { totalCount }
  }
}`;

const total = z.object({ totalCount: z.number().int() });
const AnswerSchema = z.object({
  data: z.object({
    repository: z.object({
      hasIssuesEnabled: z.boolean(),
      pullRequests: total,
      issues: total,
    }),
  }),
});

/** What gh's failure means, in words of our own where they are clearer. */
function problemOf(done: Done): string {
  if (done.failure === "missing") return "gh isn't installed";
  if (done.failure === "timeout") return "GitHub took too long";
  if (done.code === 4) return "gh isn't signed in";
  if (/HTTP 401/.test(done.stderr)) return "GitHub refused gh's sign-in";
  if (/Could not resolve to a Repository/i.test(done.stderr)) {
    return "it isn't there, or gh's sign-in can't see it";
  }
  return reasonOf(done);
}

/** Read the open totals of a repository, by its owner/name. */
export async function countOpen(
  repository: string,
  exec: Exec,
): Promise<GitHub> {
  const none = (problem: string) => ({
    repository,
    pullRequests: null,
    issues: null,
    issuesEnabled: null,
    problem,
  });
  const [owner, name] = repository.split("/");
  const done = await exec("gh", [
    "api",
    // The repository is on github.com, whatever host GH_HOST names.
    "--hostname",
    "github.com",
    "graphql",
    "-f",
    `query=${QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ], NETWORK_MS);
  if (done.failure || done.code !== 0) return none(problemOf(done));
  try {
    const { hasIssuesEnabled, pullRequests, issues } = AnswerSchema.parse(
      JSON.parse(done.stdout),
    ).data.repository;
    return {
      repository,
      pullRequests: pullRequests.totalCount,
      issues: issues.totalCount,
      issuesEnabled: hasIssuesEnabled,
      problem: null,
    };
  } catch {
    return none("gh gave an answer that can't be read");
  }
}
