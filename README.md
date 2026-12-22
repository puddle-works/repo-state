# Repository and branch state snapshot

For one local git checkout, answer its branch and head, whether it is clean, its worktrees, how it stands against its upstream on GitHub and its open pull request and issue counts, and keep each answer as a snapshot, without fetching, changing the checkout or calling a model.

## What you get

Ask puddlerouter "state of widgets", or run it yourself, and you get:

```text
~/dev/widgets
On main at b4d801b: Add the second widget
Behind origin/main on GitHub by 2
acme/widgets on GitHub: 1 open pull request, 0 open issues
Not clean: 2 changed, 1 untracked
- src/a.ts
- src/b.ts
- notes/ (untracked)
2 worktrees:
- ~/dev/widgets on main
- ~/dev/widgets-fix on fix/a (missing)
```

A folder that isn't there, or isn't the top of a git checkout, is answered "That is not a git checkout."

| Line | What it can say |
|---|---|
| Upstream | The same, ahead, behind or diverged, with counts. "The remote has commits not fetched" when the remote branch's commit isn't in your local repo. No upstream. The upstream branch is no longer there. |
| Open counts | The pull requests and issues open on github.com, or why they are unavailable. The repository is the one the branch's upstream is in, else `origin`, else the only remote. |
| Files | As `git status` lists them: an untracked folder is one name. At most 50 names, changed ones first, then how many more there are. |
| Worktrees | Every worktree of the repo. One is missing when its folder is gone, or is no longer a worktree. |

When the remote can't be read, that line says why and the rest is still answered.

## What it leaves alone

It never fetches, and changes nothing in the checkout: not a file, a ref or git's index. The upstream comparison asks the remote itself with `git ls-remote`, so it is right even when your last fetch is old.

## For the builder

Built by puddleworks-factory from the app spec `repo-state`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/e884fd4c-35cd-45b9-9c86-8679794e8b72), version 1, hash `761947a43e78a0075b5e13ce2becdeb1b8ba78a7c684464ab7730370f12cae36`.

- Extension: `@puddleworks/repo-state` in `extensions/models/repo_state.ts`
- Entry point: workflow `@puddleworks/repo-state` in
  `workflows/workflow-repo-state.yaml`
- Delivery method: `packaged_script`

### Set it up

You need `git` 2.45 or later. For the open counts you also need the GitHub CLI, `gh`, signed in with `gh auth login`.

```bash
swamp extension pull @puddleworks/repo-state
swamp model create @puddleworks/repo-state repo-state-model
```

It has one setting, `root`: the folder that holds your checkouts, `~/dev` unless you add `--global-arg root=<folder>`. Write it as a full path or starting with `~/`.

### Run it

```bash
swamp workflow run @puddleworks/repo-state --input checkout=widgets
```

`checkout` is a folder's name directly under `root`, or the full path of any checkout.

Each run is stored as a new version of the data named `result`, with every fact as a field beside the text. The last 200 snapshots are kept, for all checkouts together:

```bash
swamp data query 'behavior("repo-state-model") && name == "result"' --select content --json
```

### Known limits

- "state of" and one word is always taken for a checkout. "state of play" typed on its own is answered "That is not a git checkout."
- By phrase, a name can't end in a dot or be longer than 64 characters. Run it yourself for those, and for a checkout outside `root`.
- A `root` that isn't there fails the run. By phrase, puddlerouter then hands the question to Claude.
- The remote and GitHub each get 5 seconds to answer.
- In a shallow clone the ahead and behind counts can be wrong, and the answer says so.
- GitHub means github.com. Other hosts are compared, but not counted.
- `git status` runs any filter the checkout is set up with, such as git-lfs, as it does when you run it.
- With git's split index turned on, reading a checkout can renew the time of its `.git/sharedindex` file. Its content stays the same.
- Snapshots hold file names and paths. They stay in swamp's data, which goes wherever you keep that.

### Test it

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/repo_state.ts
$DENO test --allow-read --allow-write --allow-run --allow-env extensions/models/
```

The tests use the real `git` on throwaway repos in temporary folders, and a stand-in for `gh`.

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.
