# Contributing to Flisk

English | [简体中文](../docs/contributing/translations/CONTRIBUTING-zh_cn.md) | [繁體中文](../docs/contributing/translations/CONTRIBUTING-zh_tw.md) | [日本語](../docs/contributing/translations/CONTRIBUTING-ja.md) | [한국어](../docs/contributing/translations/CONTRIBUTING-ko.md) | [Türkçe](../docs/contributing/translations/CONTRIBUTING-tr.md)

Welcome! **Your first step: [say hello on Discord](https://discord.gg/qMu5Xn8Kaq).** Tell us who you are and what you want to work on, and we will help you pick a first task. Small fixes and large features are both useful. Start with the short [contributor guide](../docs/contributing/README.md); it walks you through finding a change, making it, checking it, and opening a pull request.

## Table of contents

- [Your first contribution](#your-first-contribution)
- [Start here](#start-here)
- [Quick setup](#quick-setup)
- [Supported platforms](#supported-platforms)
- [Getting help](#getting-help)
- [Code review](#code-review)
- [Branches, commits and pull requests](#branches-commits-and-pull-requests)
- [Try your change locally](#try-your-change-locally)
- [Changing the CLI source](#changing-the-cli-source)
- [Tests](#tests)
- [Adding a workflow job](#adding-a-workflow-job)
- [Find bugs](#find-bugs)
- [Review pull requests](#review-pull-requests)
- [Find something to work on](#find-something-to-work-on)
- [Spell check](#spell-check)
- [Labels](#labels)
- [Sign your commits](#sign-your-commits)
- [Contributor recognition](#contributor-recognition)
- [Contributor badges](#contributor-badges)
- [Add your team to the adopters list](#add-your-team-to-the-adopters-list)
- [Governance](#governance)
- [Be kind](#be-kind)

## Your first contribution

Looking for an easy place to start?

- Browse [good first issues](https://github.com/flisk-sh/flisk-cli/labels/good%20first%20issue) for small, self-contained tasks.
- Check [help wanted](https://github.com/flisk-sh/flisk-cli/labels/help%20wanted) issues for tasks needing community help.
- Visit the [Start here tracking issue (#120)](https://github.com/flisk-sh/flisk-cli/issues/120) for a curated list of beginner-friendly tasks and quests.

### What makes a good first issue

An issue should carry the `good first issue` label only when it meets all five criteria:

- **Names the file and function to edit:** Points directly to the file path and function, command, or section to change in the issue body.
- **Fits in 1 to 2 files:** Bounded enough to finish in a few hours (1–2 source files plus tests or docs) without deep repository context.
- **Has a clear way to verify:** Includes acceptance criteria and a local command or automated test to confirm the fix.
- **Needs no secrets or deployed access:** Can be reproduced and verified locally without repository secrets, external accounts, or a full Docker/Tilt stack.
- **Has a difficulty label:** Always paired with `difficulty: easy` (larger tasks use `difficulty: medium` or `difficulty: hard` with `help wanted`, not `good first issue`). Issues that do not meet these criteria lose `good first issue` (keeping `help wanted`) or gain a file pointer and difficulty label.

Maintainers can audit open issues against this definition with `scripts/gfi-audit.sh` (target: keep `good first issue` under 25% of open issues, with 100% naming a file/area and carrying a `difficulty:*` label).

## Start here

Browse the [documentation index](../docs/README.md) for a grouped map of every guide, reference and troubleshooting page.

1. [Choose your change and get the repo ready](../docs/contributing/01-first-change.md).
2. [Follow the recipe for your kind of change](../docs/contributing/02-feature-recipes.md).
3. [Check your work and open a pull request](../docs/contributing/03-open-a-pr.md).
4. [Review someone else's pull request](../docs/contributing/04-review-a-pr.md), with one-click AI review buttons.

The focused [frontend provider guide](../docs/frontend-framework-providers.md) has the exact steps for adding another Vite framework like Vue. The [backend provider guide](../docs/backend-language-providers.md) covers adding a backend language like Python. The [architecture guide](../docs/ARCHITECTURE.md) explains how the CLI, the engine, and discovery fit together end to end. For AI coding agents and automated contributors, see [AGENTS.md](../AGENTS.md) for the repository map, commands, and ground rules. Short "how to do X in this repo" recipes live in `docs/agents/`: [add a command](../docs/agents/add-a-command.md) and [add a doctor check](../docs/agents/add-a-doctor-check.md).

## Quick setup

New here? The [contributor quick start](../docs/contributing/quick-start.md) goes from clone to your first pull request in about five minutes.

**Fastest way (recommended):** open the repository in a ready-to-use environment.

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/flisk-sh/flisk?quickstart=1)
[![Open in Dev Containers](https://img.shields.io/badge/Open%20in-Dev%20Containers-2f363d?style=for-the-badge&logo=visualstudiocode&logoColor=white&labelColor=2f363d)](https://vscode.dev/redirect?url=vscode://ms-vscode-remote.remote-containers/cloneInVolume?url=https://github.com/flisk-sh/flisk-cli)
[![Open in Gitpod](https://img.shields.io/badge/Open%20in-Gitpod-2f363d?style=for-the-badge&logo=gitpod&logoColor=white&labelColor=2f363d)](https://gitpod.io/#https://github.com/flisk-sh/flisk-cli)
[![Open in Firebase Studio](https://img.shields.io/badge/Open%20in-Firebase%20Studio-2f363d?style=for-the-badge&logo=firebase&logoColor=white&labelColor=2f363d)](https://idx.google.com/import?url=https://github.com/flisk-sh/flisk-cli)
[![Open in Replit](https://img.shields.io/badge/Open%20in-Replit-2f363d?style=for-the-badge&logo=replit&logoColor=white&labelColor=2f363d)](https://replit.com/github/flisk-sh/flisk)
[![Open in DevPod](https://img.shields.io/badge/Open%20in-DevPod-2f363d?style=for-the-badge&logo=devpod&logoColor=white&labelColor=2f363d)](https://devpod.sh/open#https://github.com/flisk-sh/flisk-cli)
[![Open in StackBlitz](https://img.shields.io/badge/Open%20in-StackBlitz-2f363d?style=for-the-badge&logo=stackblitz&logoColor=white&labelColor=2f363d)](https://stackblitz.com/github/flisk-sh/flisk)
[![Open in CodeSandbox](https://img.shields.io/badge/Open%20in-CodeSandbox-2f363d?style=for-the-badge&logo=codesandbox&logoColor=white&labelColor=2f363d)](https://codesandbox.io/p/github/flisk-sh/flisk)
[![Open in VS Code](https://img.shields.io/badge/Open%20in-VS%20Code-2f363d?style=for-the-badge&labelColor=2f363d)](vscode://vscode.git/clone?url=https://github.com/flisk-sh/flisk-cli)
[![Use with Claude Code](https://img.shields.io/badge/Use%20with-Claude%20Code-2f363d?style=for-the-badge&labelColor=2f363d)](https://claude.ai/code)
[![Use with Codex](https://img.shields.io/badge/Use%20with-Codex-2f363d?style=for-the-badge&labelColor=2f363d)](https://chatgpt.com/codex)
[![Use with Devin](https://img.shields.io/badge/Use%20with-Devin-2f363d?style=for-the-badge&labelColor=2f363d)](https://app.devin.ai/?prompt=Contribute%20to%20the%20Flisk%20CLI.%20Read%20the%20contributing%20guide%20at%20https%3A%2F%2Fgithub.com%2Fflisk-sh%2Fflisk-cli%2Fblob%2Fmain%2F.github%2FCONTRIBUTING.md%20and%20walk%20me%20through%20my%20first%20change%20step%20by%20step.)
[![Use with Coder](https://img.shields.io/badge/Use%20with-Coder-2f363d?style=for-the-badge&labelColor=2f363d)](https://coder.com)
[![Use with Zed](https://img.shields.io/badge/Use%20with-Zed-2f363d?style=for-the-badge&labelColor=2f363d)](https://zed.dev)
[![Use with Cursor](https://img.shields.io/badge/Use%20with-Cursor-2f363d?style=for-the-badge&labelColor=2f363d)](cursor://anysphere.cursor-deeplink/prompt?text=Contribute%20to%20the%20Flisk%20CLI.%20Read%20the%20contributing%20guide%20at%20https%3A%2F%2Fgithub.com%2Fflisk-sh%2Fflisk-cli%2Fblob%2Fmain%2F.github%2FCONTRIBUTING.md%20and%20walk%20me%20through%20my%20first%20change%20step%20by%20step.)
[![Use with Windsurf](https://img.shields.io/badge/Use%20with-Windsurf-2f363d?style=for-the-badge&labelColor=2f363d)](https://windsurf.com)
[![Use with Codeanywhere](https://img.shields.io/badge/Use%20with-Codeanywhere-2f363d?style=for-the-badge&labelColor=2f363d)](https://codeanywhere.com)
[![Use with Augment Code](https://img.shields.io/badge/Use%20with-Augment%20Code-2f363d?style=for-the-badge&labelColor=2f363d)](https://www.augmentcode.com)
[![Use with Gemini CLI](https://img.shields.io/badge/Use%20with-Gemini%20CLI-2f363d?style=for-the-badge&labelColor=2f363d)](https://github.com/google-gemini/gemini-cli)
[![Use with Aider](https://img.shields.io/badge/Use%20with-Aider-2f363d?style=for-the-badge&labelColor=2f363d)](https://aider.chat/)
[![Use with GitHub Copilot](https://img.shields.io/badge/Use%20with-GitHub%20Copilot-2f363d?style=for-the-badge&labelColor=2f363d)](https://github.com/features/copilot)
[![Use with Antigravity](https://img.shields.io/badge/Use%20with-Antigravity-2f363d?style=for-the-badge&labelColor=2f363d)](https://antigravity.google/)

Or in VS Code: clone the repo, then **Dev Containers: Reopen in Container**.

The lightweight Dev Container provides Node.js 22 and Bun and runs `bun install` automatically. Most CLI changes only need:

```bash
bun run typecheck && bun run lint && bun run test
```

Docker and Tilt are **not** included in the default container (they are only needed when you want to try a full `flisk up`). See `.devcontainer/devcontainer.json` and the optional notes in the contributor guide if you need the heavier path.

**Local install (alternative):**

You need Git, [Bun](https://bun.sh) and Node.js 22.12+. Install the Bun version in [`.bun-version`](../.bun-version) so local runs match CI and release binaries; CI reads the same file. Docker and Tilt are not needed for most changes.

```bash
git clone https://github.com/flisk-sh/flisk-cli.git
cd flisk
bun install
bun run typecheck && bun run lint && bun run test   # about a minute; all of it should pass before you change anything
```

If one of these fails on a clean checkout, that is a bug in the project, not in your setup: please [open an issue](https://github.com/flisk-sh/flisk-cli/issues/new/choose).

### Line endings

The repository's [`.gitattributes`](../.gitattributes) pins LF for shell, Python, Starlark, Dockerfile and Tilt template files, and CRLF for PowerShell scripts. Git applies those rules on checkout, so a clone on Windows does not need `core.autocrlf` changes for Linux containers to see valid shebangs. `.editorconfig` only guides editors; it does not replace these rules. If you change them, run `node --test scripts/check-gitattributes.test.mjs` (or `npm run test:scripts`); the test asks `git check-attr` about representative paths and never rewrites the working tree.

## CLI conventions

- `-y, --yes`: answer yes to confirmations and use defaults instead of prompting (`Skip prompts and confirmations; use defaults`). Every command that accepts `--yes` also accepts `-y` and registers it with `addYesOption` in `cli/src/utils/command-helpers.ts`.
- `--force` (or `-f, --force`): overwrite or override something that already exists (such as existing configuration, a running Tilt process, or an already-current version), never "skip confirmation".

## Supported platforms

For developing and running Flisk locally:

- **macOS and Linux**: Supported directly.
- **Windows**: Supported and recommended via WSL2 (Ubuntu). Native Windows runs `flisk demo` and local-process projects (services that declare a `command`); for a Docker stack it is inspect-only (`flisk --version`, `flisk doctor`, and `flisk up --dry-run`), and `flisk up` exits with an error indicating landscape startup requires Ubuntu on WSL2. See the [WSL2 setup guide](../docs/wsl2.md) and tracking in [#622](https://github.com/flisk-sh/flisk-cli/issues/622).

## Getting help

If you have questions or encounter issues while contributing:

- **Bug report**: Use the [Bug report](https://github.com/flisk-sh/flisk-cli/issues/new?template=bug_report.yml) template. Include steps to reproduce, what happened, what you expected, and the output of `flisk doctor` and `flisk --version`.
- **Feature request**: Use the [Feature request](https://github.com/flisk-sh/flisk-cli/issues/new?template=feature_request.yml) template to suggest an idea or improvement.
- **Chat**: Ask in the [Flisk Discord](https://discord.gg/qMu5Xn8Kaq). It is the fastest way to get an answer.
- **Questions**: For quick questions, ideas, or general discussions that do not require an issue, use [GitHub Discussions](https://github.com/flisk-sh/flisk-cli/discussions) or open a question via a blank issue.

Maintainers aim to reply within one working day.

## Code review

Every change goes through a pull request targeting `main`. Before a pull request is merged (see [`.github/rulesets/main.json`](rulesets/main.json) and [branch rulesets](rulesets/README.md)):

- The required status checks enforced by the `main: require pull request` ruleset pass:
  - **`📋 Summary`** (`.github/workflows/ci.yml`): aggregate CI gate covering lint, typecheck, fuzz, schema, CLI unit tests, repo script checks, and package smoke tests.
  - **`🧐 PR summary review`** (`.github/workflows/ci.yml`): verifies the PR description includes a plain-language summary and completed verification notes.
- At least one person other than the author has approved the change. Authors cannot approve their own pull requests, and pushing new commits dismisses stale approvals (`dismiss_stale_reviews_on_push`).
- Repository admins use `pull_request`-only bypass mode (never `always`), so direct pushes to `main` are blocked and any emergency bypass happens inside a pull request.
- The reviewer checks that the change does what the linked issue asks, that it has tests (see [Tests](#tests)), and that it does not weaken security checks or validation.
- Review comments that request changes are resolved before merge, or the author explains why they do not apply.

The full steps for reviewers, including what to look at, are in [docs/contributing/04-review-a-pr.md](../docs/contributing/04-review-a-pr.md#who-can-approve-and-merge).

## Branches, commits and pull requests

### Branch names

Branch from `main` and use a short prefix for the kind of work: `fix/`, `feat/`, `ci/`, `docs/`, `perf/`, `refactor/` or `chore/`, followed by a short slug and the issue number when there is one — for example `fix/104-docs-index` or `feat/4690-checkout-identity`.

### Commit messages

Write a short imperative sentence that says what the commit does, such as "Honor traefik.healthCheck in doctor" or "Make app builds wait for the golden layers". Add `(#123)` at the end when the commit belongs to an issue. Sign off every commit with `git commit -s`; see [Sign your commits](#sign-your-commits).

Do not bump the version in `package.json` or `cli/package.json`. CI opens a `Release x.y.z (automatic version bump)` commit after a release, and [the release workflow skips those commits](../.github/workflows/release-binaries.yml) so they cannot publish an empty next version. A hand-edited version fights that flow.

### Changelog entry

If your change matters to someone who uses Flisk, add one small file to [`docs/changelog.d/`](../docs/changelog.d/README.md) with a line that starts with `- `. Do not edit `docs/CHANGELOG.md`: every open pull request would conflict with yours there. If you already did, `node scripts/changelog.mjs move` fixes it.

### A first pull request, end to end

1. Pick an issue from [good first issues](https://github.com/flisk-sh/flisk-cli/labels/good%20first%20issue) or [help wanted](https://github.com/flisk-sh/flisk-cli/labels/help%20wanted), then comment `I'll take this` so the bot assigns it to you (see [Find something to work on](#find-something-to-work-on)).
2. Fork the repository, clone your fork and create a prefixed branch from `main` as above. [01-first-change.md](../docs/contributing/01-first-change.md) covers the setup.
3. Make the change, with tests when behavior changes.
4. Run the checks for your change (below) and fix what they report.
5. Push the branch to your fork and open a pull request against `flisk-sh/flisk:main`. Fill in the [PR template](../.github/pull_request_template.md): say what changed and why, list the checks you actually ran, and end the description with `Fixes #123`.
6. Answer review comments by pushing more signed-off commits to the same branch — the PR updates itself. [04-review-a-pr.md](../docs/contributing/04-review-a-pr.md) explains what reviewers look for and how to use the AI review buttons on your own PR.

### Ready to merge

A pull request is merged only when all of these hold. Maintainers, bots and AI merge passes use the same rules.

- **Not a draft.** A draft means "not ready", even one opened as a draft by habit: its author marks it ready before anyone merges it.
- **No merge conflicts** with the base branch. A push to the base branch does not refresh the comment; run the command or the workflow again before merging.
- **CI is green on the current head commit.** `📋 Summary` passed, and `🧪 Test`, `🧰 Repo script checks` and `📦 Pack CLI` are not running or red (skipped is fine). A cancelled check that is not required, such as SonarCloud, does not count.
- **No unresolved review threads or change requests**, and at least one approval.
- **Definition of done:** the PR description answers every item of every issue it links, under `## Definition of done`. Items are the boxes (or bullets) under that heading in the issue, else under "Acceptance criteria", numbered from 1. Ticks in the issue are not read.
  - `- #123.1 done: <proof>`: the proof is a file the PR changes, or a link to a run, PR, commit, issue or comment in this repository. The same text on three or more items does not count.
  - `- #123.2 later: <reason>`: not in this PR, or only true after merge.
  - `Fixes #n` needs every item done. With items left, write `Related to #n` (at least one item done); the comment then says how much is done, for example `1 of 7 done`.
  - The bot checks that each item was answered and points at something real, not that the claim is true. The reviewer checks that. Editing the issue renumbers items and does not refresh the comment; re-run it.
- **Tests added, or a reason** on the `Tests added or why not:` line. For documentation write `Not needed: docs only`; for another exception, `Not needed: <reason>`.
- **Evidence** section filled in with the command you ran and its output.
- **DCO:** every commit is [signed off](#sign-your-commits).
- **Issue linked** (`Fixes #n`, `Related to #n`, `Part of #n`, or a `Trivial: <reason>` line when there is no issue), and no other open PR closes the same issue.

The PR readiness workflow posts one comment with each rule as pass, fail or pending and the commit it looked at, and edits it on later events. It informs and never blocks. After resolving a review thread, refresh it from **Actions → PR bot → Run workflow**, or run it yourself:

```bash
node scripts/pr-readiness.mjs 123
```

An automated merge pass runs that command and merges only on exit code 0 (1 means not ready, 2 means it could not tell).

### Checks before a push

`bun install` (or `npm install`) turns on a pre-push hook. In a few seconds it checks what most often fails in CI: the sign-off, lint, a stale `cli/dist` and the changelog entry. Each failure prints the command that fixes it. If you already have hooks of your own, they stay on; run `git config core.hooksPath .githooks` to use these. `git push --no-verify` skips the checks once. Why: [ADR](../docs/design/adr-pre-push-checks.md).

### What CI runs, and how to reproduce it

[03-open-a-pr.md](../docs/contributing/03-open-a-pr.md#what-github-runs) has the current job list. In short:

| CI job | Reproduce locally |
| --- | --- |
| Lint, typecheck, fuzz, schema (`ci.yml`) | `bun run typecheck` and `bun run lint` from the repository root |
| CLI unit tests (`ci.yml`) | `bun run test`; add `-- <filter>` to run one file |
| `cli/dist` is current (`ci.yml`) | `cd cli && npm run check:dist` after any `cli/src/` change; commit the changed `cli/dist/` files |
| Quickstart E2E: not run on pull requests (`e2e-journeys.yml` is switched off), only on a release candidate | `make test-e2e GROUP=journeys SUITE=quickstart` (needs Docker, Tilt and a built CLI) |
| Spell check and other quick checks (`ci.yml`) | `typos --config .github/_typos.toml`; see [Spell check](#spell-check) |

Docs-only pull requests still run the always-on CI jobs. No live-stack E2E suite runs on a pull request today, so run the one your change touches yourself. If a required check fails, read its log, fix the cause on the same branch and push again.

### AI-assisted contributions

AI coding assistants are welcome. You are responsible for everything you submit: read the diff, run the checks above and follow the same rules as any other contributor. Do not paste generated output you have not verified. [AGENTS.md](../AGENTS.md) is the repository map and ground rules for agents; the [AI agents guide](../docs/agents/ai-agents.md) links the rest of the agent-facing docs.

## Try your change locally

The checks tell you whether the code compiles and the tests pass; this section is about seeing your change behave. The commands below were tried on Windows 11 (Node 22.12+); the same `node cli/bin/flisk.js ...` form works on Linux and macOS. If Bun is not on your `PATH`, scaffolding commands stop at the machine check with `Bun 1.2+ must be installed on PATH` — install Bun before that step.

### Run the CLI from your checkout

You do not need a build to get started: `cli/dist/` is committed, and `cli/bin/flisk.js` runs it (see [Changing the CLI source](#changing-the-cli-source)). From the repository root:

```bash
node cli/bin/flisk.js --version   # prints the checkout's version
node cli/bin/flisk.js --help      # lists commands from this checkout
node cli/bin/flisk.js doctor      # reports Docker/Tilt readiness; changes nothing
```

For a longer session, either rebuild once after each edit or watch for changes. The scripts live in `cli/package.json`:

```bash
cd cli
npm run build          # tsc, generate command specs, tsc again, bundle
npm run build:watch    # rebuild on change (the `dev` script is `bun run build:watch`)
```

To use the plain `flisk` name instead of typing the path each time, link the package from `cli/` and undo it when you are done:

```bash
cd cli
npm link               # creates a global link to this checkout; `flisk` runs your build
flisk --version
npm unlink -g flisk-cli-internal   # remove the link (the package name in cli/package.json)
```

### Make a throwaway project

Work in an empty directory, never in a project you care about. With the linked CLI (or by prefixing each command with `node /path/to/flisk/cli/bin/flisk.js`):

```bash
mkdir /tmp/flisk-scratch && cd /tmp/flisk-scratch
flisk --version
flisk project --yes
flisk resource api --type backend --yes
flisk up --dry-run              # runs all stacks; add a stack name to filter
flisk doctor --no-ping
```

`project --yes` writes `.flisk/project.json`; `resource` needs that file, so run it in the directory you just created. See [finding bugs](../docs/contributing/finding-bugs.md#1-make-a-scratch-project) for more commands to compare with their help text.

### Do you need Docker and Tilt?

Most of `cli/src/` can be exercised with the unit tests and the commands above; no running stack is needed. Docker and Tilt are required for a live stack:

- Actually starting a stack with `flisk up`, plus `flisk status`, `flisk networks`, and anything else that reads a running stack. `flisk up --dry-run` prints the plan without starting anything and works without Docker/Tilt.
- Changes under `runtime/engine/`, `runtime/discovery/`, or the Starlark generators.

Run `node cli/bin/flisk.js doctor` to see which pieces are ready, and `make test-e2e GROUP=journeys SUITE=quickstart` for the full journey once they are. CI has Docker and Tilt available; on a machine without them a few tests may fail — compare with the latest `main` run before assuming you broke something.

### Troubleshooting

- **A global `flisk` shadows your linked one.** Check what you are running with `which flisk` (macOS/Linux) or `where flisk` (Windows PowerShell). It should point into your checkout while linked; otherwise run `npm link` again from `cli/`, or call `node cli/bin/flisk.js ...` directly to bypass the global command.
- **A stale `dist/` ignores your edit.** The bin file loads `cli/dist/cli.js` (or `cli/dist-bundle/cli.js` in a packed npm package), not `cli/src/`. Run `npm --prefix cli run build` after changing source, or use `build:watch`. To start from a clean build, run `npm --prefix cli run clean && npm --prefix cli run build`.

## Changing the CLI source

The CLI's compiled output (`cli/dist/`) and generated command spec table (`cli/src/commands/command-specs.generated.ts`) are currently committed to git so a source checkout runs `cli/bin/flisk.js` without a build step, and repo scorers (`scripts/scores/`) and Linux unit tests can load `cli/dist/` directly. Both paths are marked `linguist-generated=true` in [`.gitattributes`](../.gitattributes) so GitHub collapses them by default in PR diffs. The **`📦 Pack CLI and published package smoke test`** job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs `scripts/check-cli-dist.sh` after `npm run build` and fails if either is stale. The published npm package does not ship the full `cli/dist/` tree: `prepack` bundles it into `cli/dist-bundle/` (which `cli/bin/flisk.js` runs when present) and ships only that bundle plus the `cli/dist/` files of its `main` entry (`scripts/check-npm-package.mjs` verifies this).

After you change anything under `cli/src/`, verify or rebuild from the repository root:

```bash
npm --prefix cli run check:dist   # builds, then fails if cli/dist or command-specs.generated.ts changed

# Single copy-pasteable rebuild + commit command:
npm --prefix cli run build && git add -f cli/dist cli/src/commands/command-specs.generated.ts && git commit -s -m "Rebuild cli/dist" && git push
```

New compiled files under `cli/dist/` are gitignored, so keep `git add -f cli/dist` when staging them.

### Resolving merge conflicts in `cli/dist/` or `command-specs.generated.ts`

Never hand-merge conflict markers in compiled output. Take `main`'s copy of the generated files, rebuild from your resolved `cli/src/` files, and re-stage:

```bash
# During a merge (`git merge main`):
git checkout --theirs -- cli/dist cli/src/commands/command-specs.generated.ts
# During a rebase (`git rebase main`), use `--ours` instead of `--theirs`:
# git checkout --ours -- cli/dist cli/src/commands/command-specs.generated.ts

npm --prefix cli run build
git add -f cli/dist cli/src/commands/command-specs.generated.ts
```

The CI bot can rebuild `cli/dist/` and push it for pull requests from this repository. It cannot push to pull requests from forks, so from a fork you may leave the compiled files out: a bot rebuilds them on `main` after the merge. If you do commit them, they must match the build.

Related contributor DX tracking: committed build output ([#466](https://github.com/flisk-sh/flisk-cli/issues/466)), `cli/README.md` conflict hotspots ([#458](https://github.com/flisk-sh/flisk-cli/issues/458)), and a single local verify command ([#463](https://github.com/flisk-sh/flisk-cli/issues/463)).

## Tests

Every new feature or behavior change needs automated tests in the same pull request. A change that affects a running stack (a resource type, a command or MCP tool that talks to the stack, `flisk up`, routing or the engine) also needs an end-to-end test. [Writing an e2e test](../docs/contributing/05-write-e2e.md) explains when, where and how, including the deliberate-break evidence a new suite needs. Put tests next to the code they cover, or in the existing suite for that area (`cli/src/**/__tests__/`, `tests/fuzz/`). A bug fix adds a test that fails before the fix and passes after it. If a test is not practical, the pull request says why and links an issue that tracks adding it. Reviewers check this in every pull request, and the checks listed in [03-open-a-pr.md](../docs/contributing/03-open-a-pr.md#run-the-checks-for-your-change) run the suite in CI.

### Running tests

Start with the fast Vitest loop. It runs on your own machine without Docker or Tilt:

```bash
# All CLI unit tests (from the repository root)
npm test

# One file — fast, Docker-free
cd cli && npx vitest run src/utils/__tests__/paths.test.ts

# One test by name
cd cli && npx vitest run src/utils/__tests__/paths.test.ts -t "should find project root when .flisk/project.json exists"

# Re-run tests as you edit
cd cli && npm run test:watch
```

`npm test` runs every Vitest test in `cli/`, the same leg CI runs on Linux. On Windows a few stack-related tests can fail because they expect a Linux runner; use the single-file command for a quick local check and compare with the latest CI run on `main` before assuming you broke something.

| Layer | What lives there | Command (from repo root) | Needs |
| --- | --- | --- | --- |
| CLI unit tests | `cli/src/**/__tests__/*.test.ts` | `npm test` (or `make test-ts`) | Node.js 22.12+, dependencies installed; no Docker/Tilt |
| Tilt-engine tests | `tests/tilt-engine/` | `make test-tilt-engine` | Python + `tests/requirements.txt`; no Docker/Tilt |
| Fast Python / generator tests | `tests/` with `fast` or `generator` markers | `make test-fast` / `make test-generator` | Python + pytest; no Docker/Tilt |
| Shell and static checks | `scripts/**/*.test.mjs`, repo checks | `make test-shell` | Node, shellcheck; no Docker/Tilt |
| Live-stack e2e | `tests/e2e/<group>/<suite>/` | `make test-e2e GROUP=<group> SUITE=<suite>` | Docker, Tilt, built `flisk` |

`make test` runs the TypeScript, Python and shell layers; `make help` lists every target. The Python layers need the packages in `tests/requirements.txt`.

Put a new unit test in a `__tests__/` directory next to the module it covers, named `<module>.test.ts`. This example, adapted from [`paths.test.ts`](../cli/src/utils/__tests__/paths.test.ts), uses a temporary directory so each run starts clean:

```ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findProjectRoot } from "../paths.js";

describe("findProjectRoot", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "flisk-test-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  it("finds a project root", () => {
    mkdirSync(join(dir, ".flisk"));
    writeFileSync(join(dir, ".flisk", "project.json"), JSON.stringify({ version: "2" }));
    expect(findProjectRoot(dir)).toBe(dir);
  });
});
```

If a test is flaky or fails only on your machine, fix the code or the test setup (for example, give it its own temporary directory and clean it up) instead of leaving a `.skip`. Do not skip a test to make a check pass. If you cannot reproduce the failure locally, compare with the latest CI run on `main` and ask in the issue or on Discord.

### Unit tests and coverage

Flisk uses [Vitest](https://vitest.dev/) for CLI unit testing. You can run tests directly with Bun from the repository root:

- **Run all unit tests**:
  ```bash
  bun run test
  ```
- **Run a single test file or filter** (fast while writing tests):
  ```bash
  bun run test -- <filter-or-filename>
  # example:
  bun run test -- completion-install
  ```
- **Re-pin generated-file hashes** (after a deliberate template or generator change; `tests/generated/` fails with the new hash in the message):
  ```bash
  UPDATE_GOLDEN=1 bun run test -- tests/generated
  ```
  This rewrites the pinned sha256 values in the two test files. Review the diff and commit it with your change.
- **Run with coverage report**:
  ```bash
  cd cli && bun run test:coverage
  ```
  This runs all unit tests with v8 coverage, prints a summary table in the terminal, generates an HTML report you can open in `cli/coverage/index.html`, and writes machine-readable summaries to `cli/coverage/coverage-summary.json`.

For a comprehensive guide covering Vitest structure, mocking external dependencies, test doubles, temporary projects, and golden files, see [Writing CLI unit tests](../docs/contributing/08-write-cli-unit-tests.md).

### Where to put unit tests

- Place unit tests in a `__tests__/` directory directly next to the module they verify. For example:
  - CLI commands: `cli/src/commands/__tests__/<command>.test.ts`
  - Shared utilities: `cli/src/utils/__tests__/<utility>.test.ts`
- **Naming**: Name the test file after the source file, suffixed with `.test.ts` (for example, `completion-install.test.ts` tests `completion-install.ts`).
- **Prefer pure unit tests with mocks**: Keep tests fast, isolated, and deterministic. Avoid spawning live Docker containers or Tilt processes in unit tests; instead, mock external commands, file systems, or process executions using Vitest (`vi.mock()`) or test doubles from `cli/src/test-support/doubles.ts`.

### Coverage baseline and the ratchet process

High-risk CLI areas are protected by a coverage floor recorded in [`cli/coverage-baseline.json`](../cli/coverage-baseline.json). The coverage ratchet script ([`cli/scripts/coverage-ratchet.mjs`](../cli/scripts/coverage-ratchet.mjs)) verifies in CI that line and branch coverage in protected areas never regresses.

#### 1. Purpose of the baseline file

The baseline file sets minimum percentage thresholds for lines and branches across five high-risk CLI areas:
- **`install and update`**: `src/commands/upgrade.ts`, `src/utils/flisk-version.ts`, `src/utils/bun-floor.ts`, `src/utils/bun-requirement.ts`
- **`command implementations`**: all CLI commands under `src/commands/`
- **`validation`**: core schema and argument checks in `src/utils/validation.ts`
- **`discovery`**: path discovery and service contexts in `src/utils/discovery-paths.ts` and `src/utils/discovery-context.ts`
- **`stack and project handling`**: stack and project management in `src/utils/stack-*.ts` and `src/utils/project-*.ts`

#### 2. How the ratchet works

When CI runs `bun run test:coverage` inside `cli/`, Vitest generates a detailed JSON summary (`cli/coverage/coverage-summary.json`). The ratchet script:
1. Filters and maps covered lines and branches to their corresponding areas.
2. Calculates exact percentages (floored to two decimals so measurements never artificially exceed reality).
3. Compares each area against the floor in `cli/coverage-baseline.json`. If coverage falls below the baseline (even by 0.01%), the CI step fails with exit code `1` and details the drop in points.

To test the ratchet locally against your current coverage:
```bash
cd cli
bun run test:coverage
node scripts/coverage-ratchet.mjs
```

#### 3. Raising and lowering baselines

- **Raising a baseline (ratcheting up)**: When you add unit tests that increase an area's coverage, lock in that improvement! Run the ratchet with `--update` to rewrite `cli/coverage-baseline.json`:
  ```bash
  cd cli
  bun run test:coverage
  node scripts/coverage-ratchet.mjs --update
  ```
  Review `git diff cli/coverage-baseline.json` and include the updated baseline in your pull request.
- **Lowering a baseline**: Lowering a baseline is restricted and should be rare (for example, during major refactors or when deleting obsolete code). Any lower baseline must be isolated in its own single-purpose commit titled `coverage: lower baseline for <area>` with a clear explanation in the commit body.

#### 4. Finding coverage summaries in CI

CI makes coverage feedback accessible across several touchpoints:
1. **GitHub Actions Step Summary**: The `Coverage summary` step writes an overall lines, statements, functions, and branches table directly into `$GITHUB_STEP_SUMMARY` visible on the workflow run overview page.
2. **PR Test Summary Comment**: The test reporter aggregates `test-results/coverage-ratchet.json` and posts an automated pull request comment detailing per-area status.
3. **HTML Coverage Artifact**: Full interactive HTML reports are uploaded as the `cli-coverage-html` artifact (retained for 14 days), letting you inspect exact uncovered lines in any browser.
4. **Ratchet Gate Failure Log**: If coverage drops, the `Coverage ratchet for high-risk areas` step logs exactly which metric dropped and by how many points.

### Example test patterns to reference

New to writing tests for Flisk? Take a look at these existing test suites for patterns and conventions:
- **Command execution and flag contracts**: [`cli/src/commands/__tests__/completion-install.test.ts`](../cli/src/commands/__tests__/completion-install.test.ts)
- **Pure logic and validation**: [`cli/src/commands/__tests__/api-path-constants.test.ts`](../cli/src/commands/__tests__/api-path-constants.test.ts)
- **Mocking external processes and environment variables**: [`cli/src/commands/__tests__/agent-sessions.test.ts`](../cli/src/commands/__tests__/agent-sessions.test.ts)

Run focused checks from the repository root while you work, then use `make test` as the comprehensive pre-PR entry point:

| I changed | Run |
| --- | --- |
| TypeScript or CLI logic | `make test-ts` |
| Python code, generators or Starlark-related logic | `make test-python` |
| Shell verification scripts or e2e suite files | `make test-shell` |
| Anything that runs against a live stack | `make test-e2e GROUP=<group> SUITE=<suite>` (see [writing an e2e test](../docs/contributing/05-write-e2e.md)) |
| Multiple areas or anything before a PR | `make test` |

The TypeScript target requires Bun and Node.js 22.12+. The Python target requires the packages in `tests/requirements.txt`; it includes the known clean-checkout failures tracked in [#700](https://github.com/flisk-sh/flisk-cli/issues/700) rather than hiding or skipping them. The shell target runs Bash syntax validation on `scripts/verify-*.sh` and the e2e suites, validates every `tests/e2e/<group>/<suite>/suite.json`, and runs the e2e helper unit tests. It does not start a stack. Run an affected verification script separately when you need its real integration coverage; those scripts document their own arguments and may require Docker, Tilt, a built CLI or network access.

CI also installs the published `@flisk-sh/flisk` package from npm in the `package` job (`.github/workflows/ci.yml`, "Pack CLI"). The job installs the exact version pinned in `.github/npm-package-smoke/package.json` through its `package-lock.json` (`npm ci`), and fails if `flisk --version` does not report exactly that version. The `npm-registry-audit` job runs the package-contents check on the same published tarball. To bump the pin, run `npm view @flisk-sh/flisk version`, confirm the release is live, then run `npm install --save-exact --package-lock-only --ignore-scripts @flisk-sh/flisk@1.4.1` (with that version) inside `.github/npm-package-smoke/` and push. If it fails with a registry error, re-run the job first; a persistent failure usually means the pinned version is not published yet or the registry is unreachable.

## Adding a workflow job

Every job costs a runner slot, and on a busy day a job waits for one much longer than it works. For one pull request commit (2026-11-11, #3894) 34 jobs waited 78 minutes for runners to do 25 minutes of work, and four jobs (the resource-types gate, DCO, Security Scans, PR area labels) did 7 to 9 seconds each. Before you add a job:

- Add a step to an existing job when the check is short (under about 30 s) and needs the same checkout. `ci.yml` already groups these: `lint` (lint, typecheck, fuzz, schema), `package` (pack, published-package smoke) and `quick-checks` (spell check, docs, secret scan).
- Keep a required check's name stable: a skipped job still reports its name, a job that is never created does not.
- Measure the wait with `started_at - created_at` from `gh api repos/flisk-sh/flisk/actions/runs/<id>/jobs`, and paste the before and after in the pull request.

## Find bugs

You do not need to write code to help. Run a command, compare what it prints with what Flisk promises (its `--help`, the docs, or another command), and report any difference. That is a bug.

[Finding bugs in Flisk](../docs/contributing/finding-bugs.md) has the exact steps: a scratch project to test in, a checklist of commands with the output you should see, the patterns that found past bugs, and the report format maintainers can act on. For example, if `flisk networks` lists no URLs while `flisk up --dry-run` prints them, the two commands disagree, so one of them is wrong.

## Review pull requests

You can help without writing code by reviewing open [pull requests](https://github.com/flisk-sh/flisk-cli/pulls). Every PR ends with **Grok**, **Claude**, and **Codex** buttons that open an AI chat already asked to review that PR. The AI is your helper: check what it says against the diff, then submit your own review on GitHub as **Comment**, **Approve**, or **Request changes**.

Before your first review, read the [required docs](../docs/contributing/04-review-a-pr.md#before-your-first-review-required-reading) (about an hour, once). [Review a pull request](../docs/contributing/04-review-a-pr.md) then explains the buttons step by step, with example comments for approving and for requesting changes.

## Find something to work on

- [The Flisk Journey](../docs/journey/README.md): pick an island, finish a quest, rank up (8 kyu → 1 dan)
- [Good first issues](https://github.com/flisk-sh/flisk-cli/labels/good%20first%20issue)
- [Help wanted](https://github.com/flisk-sh/flisk-cli/labels/help%20wanted)
- [Hunt for bugs](../docs/contributing/finding-bugs.md) with the step-by-step checklist
- [Report a bug or ask a question](https://github.com/flisk-sh/flisk-cli/issues/new/choose)

If you pick an issue, comment `I'll take this` (or `I would like this one`, `I'd like to work on this`, `Can I take this?`). A bot assigns you and adds the `claimed` label so two people do not do the same work. A claim with no pull request is nudged after 14 days and released after 21; a draft PR counts as progress. For a bug report, include the output of `flisk doctor` when you can.

## Spell check

Install the pinned checker with `cargo install typos-cli --version 1.50.3`, then run `typos --config .github/_typos.toml` from the repository root to check spelling.

## Labels

Use labels to find work that fits your interests and experience. Maintainers apply
labels during triage; issue forms and the PR labeler also apply some automatically.
The live [label list](https://github.com/flisk-sh/flisk-cli/labels) includes
each label's description.

| Label | Meaning | When it is applied |
| --- | --- | --- |
| `bug` | Something does not work as expected. | Bug report forms and confirmed defects. |
| `enhancement` | A feature or improvement. | Feature request forms and accepted improvements. |
| `documentation` | Missing, incorrect, or unclear documentation. | Documentation forms and docs work. |
| `good first issue` | A small, self-contained task meeting all five rules in [What makes a good first issue](#what-makes-a-good-first-issue). | Maintainers apply alongside `difficulty: easy` (audited with `scripts/gfi-audit.sh`). |
| `help wanted` | A task that needs community help, often larger than a first issue. | Maintainers welcome someone taking it on; stays when `good first issue` is removed. |
| `difficulty: easy`, `difficulty: medium`, `difficulty: hard` | A few hours, a day or two, or work requiring deep repo knowledge or design. | Required on every `good first issue` (`difficulty: easy`); complements `help wanted` on larger tasks. |
| `question` | A request for clarification. | Maintainers triage a question rather than an implementation task. |
| `duplicate` | Another issue or PR already covers the work. | Maintainers link the original discussion. |
| `invalid`, `wontfix` | An invalid report or work the project will not take on. | Maintainers explain why the issue does not proceed. |
| `premium` | Premium license requests and paid features. | The premium issue form or maintainer triage. |
| `tracking` | An umbrella issue with related tasks. | Maintainers group work that spans multiple issues. |
| `community`, `examples`, `growth` | Community work, sample projects, or adoption improvements. | Maintainers identify outreach and adoption tasks. |
| `dx`, `design`, `guide` | Developer experience, visual or UX polish, or written guides. | Maintainers identify the kind of improvement. |
| `testing`, `ci`, `packaging` | Tests, GitHub Actions, or installers and packages. | Maintainers identify verification and delivery work. |
| `agents` | Documentation and files for AI coding agents. | Maintainers identify agent-facing work. |
| `rfc` | A design discussion before implementation. | Maintainers request agreement on a proposal's scope. |
| `windows` | Windows and WSL2 support. | Maintainers identify platform-specific work. |
| `performance`, `benchmark` | Speed or memory improvements, or measurement tooling. | Maintainers identify optimization and measurement work. |
| `hacktoberfest` | Work participating in Hacktoberfest. | Maintainers select eligible contributions for the event. |
| `area:*` | The affected surface, such as `area: tui`, `area: doctor`, or `area: cli`. | Maintainers label issues; the PR labeler derives areas from changed paths. |
| `tech:*` | A relevant technology, such as TypeScript, Docker, or Tilt. | Maintainers identify the tools involved in a task. |
| `rank:*`, `island:*` | Task size and topic on the Flisk Journey. | Maintainers place a quest on the contributor map. |
| `event:*` | Work targeting a named event, such as GitHub Universe. | Maintainers organize event-specific work. |

## Exit codes

CLI commands use a single error style and exit code convention. Report user-facing errors through `FliskError`, `showError`, or `showErrorAndExit` in `cli/src/utils/errors.ts` (which prefix the headline on `stderr` with `❌` and print optional `💡 Suggestions:` lines) rather than ad-hoc `chalk.red(...)` calls.

| Exit code | Meaning | Examples |
| --- | --- | --- |
| `0` | The command or check succeeded (including non-blocking warnings). | `flisk status`, `flisk config verify` on a clean project, `flisk doctor` with warnings only. |
| `1` | A blocking finding, missing prerequisite, or command/runtime failure. | Missing `.flisk/project.json`, `flisk config verify` drift, failed `flisk doctor` check, unreachable Tilt, native Windows startup refusal, failed smoke check, or a project whose vendored engine is too old for `flisk up --env-file`. |
| `2` | Invalid CLI arguments/flags, unknown `--only` / `--service` names, an unexpected internal error in `--json` mode, or `flisk up` hand-edited generated file drift (`DRIFT_EXIT_CODE = 2`, kept at `2` for CI compatibility). | Invalid `--port` or `--tail`, unknown service selector, malformed `.flisk/project.json` under `--json`, `flisk up` when `.autogenerated/` files were edited by hand, or a rejected `--env-file` path that is missing, unreadable or outside the project. For `flisk up`, arguments the user typed wrong exit `2` and keep their error code: an unknown `--only` service (`UNKNOWN_SERVICE`), an unknown `--profile` (`UNKNOWN_PROFILE`), an invalid `--wait-timeout` (`INVALID_WAIT_TIMEOUT`), or a rejected `--env-file` (`ENV_FILE_INVALID`). Exit `1` is for a failure instead, such as a mixed-runtime or missing-command stack. |

## Sign your commits

Every commit needs a [Developer Certificate of Origin](../docs/project/DCO) sign-off. Add it with `git commit -s`, which appends `Signed-off-by: Your Name <you@example.com>`. To fix existing commits, run `git rebase --signoff origin/main` and force-push your branch. A pull request check fails when a commit is missing the line.

## Contributor recognition

Every contribution matters. When your pull request is merged:

- You are credited in the automated GitHub release notes for the next release.
- Your contribution is recorded in [CHANGELOG.md](../docs/CHANGELOG.md).
- You are recognized across the project contributor list and All Contributors records.

## Contributor badges

Every merged community PR earns you a personal `FLISK HALL OF FAME` badge you can copy into your portfolio or README. Your badge appears in the [Hall of fame: community contributors](https://github.com/flisk-sh/flisk-cli/issues?q=is%3Aissue+is%3Aopen+label%3Acommunity) issue alongside a copy-ready markdown snippet.

See [Contributor badges](../docs/contributing/contributor-badges.md) for how to find and use your badge.

## Add your team to the adopters list

Run Flisk on your own repository? You can be listed in [ADOPTERS.md](../docs/project/ADOPTERS.md) in either of two ways: open the [We use Flisk](https://github.com/flisk-sh/flisk-cli/issues/new?template=we-use-flisk.yml) issue form, or add a row to the table in a pull request. [What counts](../docs/project/ADOPTERS.md#what-counts) explains what to link and what does not count.

## Governance

See [GOVERNANCE.md](../docs/project/GOVERNANCE.md) for how decisions are made and maintainers are added, [MAINTAINERS.md](../docs/project/MAINTAINERS.md) for who can merge, and [ADOPTERS.md](../docs/project/ADOPTERS.md) for teams using Flisk.

## Be kind

By taking part, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Please report security problems privately using [SECURITY.md](SECURITY.md), not in a public issue.
