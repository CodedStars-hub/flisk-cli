# 4. Review a pull request

Anyone can review a pull request. Every review follows the same rules:

1. Use an AI review button for the first pass.
2. Check every point the AI makes against the diff yourself.
3. Submit your own review on GitHub and say what you checked.

You are responsible for the review you submit, not the AI.

## Before your first review: required reading

Read these before you review. They take about an hour in total, and you only do it once. Without them you cannot tell whether the AI's comments are right.

**What Flisk is**

- [ ] [README](../../README.md): what Flisk does and the commands people use.
- [ ] [Project overview](../project-overview.md): the Project → Stack → Resource model.
- [ ] [Scope](../scope.md): what Flisk is for, and what it is not for.
- [ ] [Generated files](../generated-files.md): which files Flisk writes. Never edit generated files by hand; change the input that produces them.

**How we work**

- [ ] [Contributing](../../.github/CONTRIBUTING.md): labels, issue claims, and DCO sign-off.
- [ ] [1. Get ready to make a change](01-first-change.md): when a change needs an OpenSpec proposal.
- [ ] [2. Recipes for each kind of change](02-feature-recipes.md): where code lives and which checks each change needs.
- [ ] [3. Open a pull request](03-open-a-pr.md): what a good PR has, including before-and-after evidence.

**Rules everyone follows**

- [ ] [Code of Conduct](../../.github/CODE_OF_CONDUCT.md): how we talk to each other in reviews.
- [ ] [Security policy](../../.github/SECURITY.md): report security problems privately, never in a PR comment.
- [ ] [Governance](../project/GOVERNANCE.md) and [Maintainers](../project/MAINTAINERS.md): who decides and who merges.

Then try it once: run the [quick setup](../../.github/CONTRIBUTING.md#quick-setup) so you can check out a PR and run its checks yourself.

## The short version

1. Open the PR on GitHub and scroll to the end of its description.
2. Click **Grok**, **Claude**, or **Codex** under **Review this PR in**.
3. Read the AI's answer. Check each point against the diff yourself.
4. On the PR, click **Files changed**, then **Review changes** (top right; on some layouts **Submit review**).
5. Write your comment, choose **Comment**, **Approve**, or **Request changes**, and click **Submit review**.

## Ready to merge

Merge only a pull request that meets the [ready to merge rules](../../.github/CONTRIBUTING.md#ready-to-merge). The readiness comment on the PR shows each one.

## The AI is your helper, not the reviewer

The AI buttons open a chat with an AI assistant. That assistant is yours: it answers you, in your own account, and the chat is not shared with the PR author or other reviewers. It does not post anything on GitHub, approve anything, or change any code.

You are the reviewer. The review that counts is the one you submit on GitHub under your name. So:

- **Check before you copy.** The AI can be wrong. It can invent a problem that is not in the diff, or miss a real one. Open the file and line it names and confirm it yourself.
- **Write in your own words.** Paste only the points you checked and agree with. Delete the rest.
- **Say what you did not check.** "I read the code but did not run it" is a useful review.
- **Never paste secrets into the chat.** Tokens, passwords, and private URLs do not belong in an AI chat or in a PR comment.

## How the AI review buttons work

> The [workflow](../../.github/workflows-disabled/ai-review-buttons.yml) that adds these buttons is switched off, so a new PR has none. To do the same by hand, paste the message below with the PR's link into any AI chat.

While it is on, the workflow adds this section to the end of the PR description when someone opens, reopens, or edits a PR:

> **Review this PR in**
> \[Grok\] \[Claude\] \[Codex\]
>
> Shared by [@flisk-sh](https://github.com/flisk-sh) · [flisk](https://github.com/flisk-sh/flisk-cli) · If this helps, please ⭐ [star flisk](https://github.com/flisk-sh/flisk-cli)

Each button is a plain link. It opens the AI's website in a new tab with this message already typed:

```text
Review this pull request. Read the title and diff at <PR URL>.
```

| Button | Opens |
|---|---|
| **Grok** | grok.com |
| **Claude** | claude.ai |
| **Codex** | chatgpt.com |

Pick whichever you already use. They all get the same message. If the buttons help, use the footer link to star the repository. Each site may ask you to sign in; if the chat opens empty after that, click the button again. If you are not signed in, copy the message above, put the PR's link in it, and paste it into any AI chat.

Things to know:

- **Nothing runs in CI.** The workflow only writes the links into the description. No AI is called until you click.
- **Your text is safe.** The section goes after the author's text and never changes it. If the author is editing the description at the same moment, the workflow skips the update instead of overwriting their edit.

### Ask better follow-up questions

The first answer is a summary. Ask follow-ups to get a more useful review:

- "Which change could break existing users? Show me the file and line."
- "Is anything in this diff missing a test?"
- "Does the PR description match what the code actually does?"
- "Explain `cli/src/commands/up.ts` lines 40–60 like I am new to the project."
- "Write a short, friendly review comment for the problems you are sure about."

### Merge conflict buttons

This [workflow](../../.github/workflows-disabled/ai-conflict-buttons.yml) is switched off too; resolve a conflict by merging `main` into the branch. While it is on and a PR conflicts with `main`, it posts one comment on the PR with **Resolve conflict** buttons for Grok, Claude, and Codex. These give the AI step-by-step instructions to merge `main` into the branch and push the fix. If the AI cannot push to that branch (for example, a fork you do not own), the instructions tell it to push a `fix/<PR number>-conflict` branch instead and open a replacement PR. If the original PR says `Fixes #N`, the replacement says it too. Check the result like any other change, and comment on the original PR with a link to the replacement. When the conflict is gone, the same comment changes to say so and the buttons disappear.

## Review with Codex

The **Codex** button opens ChatGPT with the review message filled in. The chat may not be able to open the PR link, for example if it cannot reach GitHub. If it cannot read the diff, use the local checkout below.

1. Click **Codex** on the PR and sign in to ChatGPT if asked.
2. Ask it to list the files that changed, then open each one from the diff.
3. Ask for the points it is sure about, with the file and line. Check each one in **Files changed** before you agree.

If you already use the Codex CLI, you can review a local checkout instead, so the AI reads the real files:

```bash
gh pr checkout 123
```

Then start Codex in that folder and give it the same message, with your own question at the end. Ask it to run nothing that changes state (no installs, pushes, or deletes), and to read the diff against `main`.

Codex answers in your account, just like the other buttons. Do not paste anything from the PR's private context, such as a security report or a private URL, into the chat.

## Review with Flisk Chat

[Flisk Chat](https://chat.flisk.si) can post a first-pass review on the PR itself. It is optional and it does not replace your review: it reads the diff and writes a summary, comments on exact lines, suggested fixes and a verdict, all labelled with the model that wrote them. Check each point against the diff the same way as with the AI buttons.

1. A maintainer installs the [flisk-chat GitHub App](https://github.com/apps/flisk-chat/installations/new) on the repository (once).
2. Write one of these as a comment on the PR:

| Comment | What happens |
|---|---|
| `@flisk-chat review` | Reads the diff and posts one review in about 20 seconds. |
| `@flisk-chat review run` | The same, and also checks the PR out on one of your own computers, runs install, lint, typecheck and tests, and posts the output. |
| `@flisk-chat auto on` | Reviews every new non-draft PR in the repository by itself. `@flisk-chat auto off` stops it. |

Things to know:

- **Who can ask:** only people who can push to the repository. Nothing runs on a PR unless someone asks, or `auto on` was written in that repository.
- **Spelling:** write `@flisk-chat`. Plain `@chat` pings a real GitHub user.
- **Which AI:** the free Flisk Wolf model (10 reviews a day per person, the first 14 KB of the diff), or your own OpenRouter, Claude or OpenAI key. Save it once at [chat.flisk.si/reviews](https://chat.flisk.si/reviews). The key is stored encrypted and you can delete it there.
- **Your AI, your cost:** with your own key, each review you ask for uses your tokens. `auto on` uses the AI and limit of the person who wrote it, so turn it on only if you accept that.
- **Still your review:** the bot can approve or request changes on the PR. Treat that as a suggestion. Submit your own review under your name.

## What to look at

You do not have to check everything. Pick what you can, and say what you covered.

- [ ] **Does it do what the description says?** Compare the title and "What changed" with the diff.
- [ ] **Is it one focused change?** Unrelated edits should be a separate PR.
- [ ] **Is there proof?** For a fix or behavior change, the PR should show real before-and-after output (see [Show what changed](03-open-a-pr.md#show-what-changed)).
- [ ] **Are the checks green?** Look at the checks at the bottom of the **Conversation** tab. A red check needs fixing or an explanation.
- [ ] **Are docs updated?** A new option or changed command needs its docs changed too.
- [ ] **Is anything risky?** Secrets, deleted files, changed defaults, or a new dependency deserve a question.
- [ ] **Can you understand it?** If you, as a newcomer, cannot follow the code, say so. That is useful feedback too.

## Rate each problem: P0, P1, P2, P3

Give every problem you find a severity. The severity decides your review.

| Severity | What it means | Examples |
|---|---|---|
| **P0** | Breaks users or is unsafe. | Leaked secret, security hole, data loss, `flisk up` or `npx @flisk-sh/flisk demo` broken, crash on a common path. |
| **P1** | A real bug or a broken contract. | Wrong behavior, `--json` output or MCP tool contract changed without notice, behavior change with no test, `cli/src/` changed but `cli/dist/` not rebuilt, red required check. |
| **P2** | Must fix before merge, but nothing breaks today. | Missing docs for a new option or command, a missing edge-case test, a hand-edited generated file, unrelated changes mixed into the PR. |
| **P3** | Nice to have. | Naming, wording, style, a small refactor. Mark it `nit:` or `optional:`. |

**Rule: if the PR has any P0, P1, or P2 problem, choose Request changes.** Do not approve it, even with a comment. Approve only when every remaining problem is P3. Put the severity at the start of each comment, for example `P1: up.ts line 52 reads the flag but never passes it on`.

**Put every P0, P1, or P2 problem in a line comment, not only in the summary.** PRs merge themselves through the merge queue once checks are green (see [Who can approve and merge](#who-can-approve-and-merge)). An open line comment is a thread that must be resolved before merge, so it holds the PR. A problem written only in the review summary does not.

## Leave comments on lines

1. Open the **Files changed** tab.
2. Hover over a line and click the blue **+** that appears. Drag to select several lines.
3. Type your comment.
4. Click **Start a review** (or **Add review comment** if you already started). This keeps your comments as a draft until you submit, so the author gets one notification instead of many.

**Add single comment** posts right away instead. Use it for a quick question, not for a full review.

To suggest an exact fix, click the **±** icon (**Insert a suggestion**) in the comment box and edit the code inside the block. The author can apply it with one click.

## Submit your review

Click **Review changes** at the top right of **Files changed**, write a summary, and pick one of three options.

### Comment: feedback without a decision

Use **Comment** when you have questions or small notes, or when you only checked part of the PR.

```markdown
Read the CLI changes; did not run them.

Question: what happens when `--port` is 0? The help text does not say.
```

### Approve: "this is ready", with notes

Use **Approve** when you checked the PR, it is good to merge, and only P3 problems remain. You can approve and still leave small comments. Mark them clearly as optional so the author knows they do not block the merge.

```markdown
Looks good. I ran `bun run test` on this branch and tried `flisk up --dry-run` in the restaurant example: the new URLs show up as described.

Optional (nit): `parsePort` could use a test for an empty string. Fine to do in a follow-up.
```

### Request changes: "not yet", with reasons

Use **Request changes** when something must be fixed before merge: any P0, P1, or P2 problem. This is how you reject a PR on GitHub: it does not close the PR, it tells the author what to fix. Always say what is wrong, where, and what would make it OK.

```markdown
Thanks for this! Two things need fixing before merge:

1. `cli/src/commands/up.ts` line 52: the new flag is read but never passed to the generator, so `--no-cache` has no effect. Could you pass it through and add a test?
2. The README still shows the old flag name `--nocache`.

Everything else looks good. Happy to re-review once these are in.
```

When the author pushes a fix, open **Files changed** again, check the new commits, and submit a new review. Choose **Approve** if the problems are fixed. Your old "changes requested" stays on the PR until you submit a new review.

### Closing a PR

Requesting changes is not the same as closing. Only maintainers close PRs, usually when the change will not be accepted or the author stopped responding. If you think a PR should be closed, say why in a **Comment** and let a maintainer decide.

## Write kind, clear comments

- Say what is good, not only what is wrong.
- Be specific: name the file and line, and explain why.
- Ask instead of order: "Could this be…?" works better than "Change this."
- Label small things as `nit:` or `optional:` so the author knows they do not block the merge.
- Review the code, not the person.

Follow the [Code of Conduct](../../.github/CODE_OF_CONDUCT.md) in every comment.

## From the terminal (optional)

With the [GitHub CLI](https://cli.github.com) you can do the same from your terminal:

```bash
gh pr checkout 123
```

```bash
gh pr review 123 --comment --body "Read the CLI changes; did not run them."
```

```bash
gh pr review 123 --approve --body "Ran bun run test on this branch; looks good."
```

```bash
gh pr review 123 --request-changes --body "The new flag is never passed to the generator (up.ts line 52)."
```

## Who can approve and merge

`main` uses a [merge queue with auto-merge](https://github.com/orgs/flisk-sh/discussions/2998). A PR merges itself when:

- the required checks pass, and
- every review thread (line comment) is resolved.

## Approve CI for fork pull requests

GitHub holds workflow runs triggered by a fork pull request in `action_required` until a maintainer approves them. Because approving executes untrusted PR code on project runners, follow this procedure before approving any run:

1. **Approval is per head and per workflow.** Every time the PR head changes (new push, rebase, or `gh pr update-branch`), GitHub creates new `action_required` runs for both `🔀 PR | CI | Checks` and `GEL`, and each must be approved again.
2. **Inspect changed paths first and hold sensitive paths.** Never auto-approve a PR that changes any of:
   - `.github/` (workflows, composite actions, rulesets, automation)
   - `scripts/` (repository scripts and CI helpers, including `scripts/approve-fork-ci.mjs` itself)
   - Package manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `requirements*.txt`)
   - Lockfiles (`bun.lock`, `bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `go.sum`, `uv.lock`, `poetry.lock`)
   For sensitive paths, read the full diff carefully before approving runs manually.
3. **Respect the runner queue throttle.** Do not approve fork runs while more than 10 workflow runs are already `queued` (configurable with `--max-queued`).
4. **Use the approval helper** for routine source-only fork PRs:

```bash
node scripts/approve-fork-ci.mjs <pr-number> --dry-run   # preview safety checks and pending runs
node scripts/approve-fork-ci.mjs <pr-number>             # approve all action_required runs for the current head
```

The helper checks all changed paths against the sensitive-path hold list, checks queued runs against the throttle, and approves every `action_required` run for the PR's current head SHA. It refuses and names any path that triggered a hold.

- **Security review rule for `pr-bot.yml`:** [`.github/workflows/pr-bot.yml`](../../.github/workflows/pr-bot.yml) uses `pull_request_target` and `workflow_run` without checking out fork code. Its only checkout is the default branch, for the readiness script. Reject any change that checks out the PR head or executes PR code in that workflow.
- **Repository fork-approval policy (Option B in #467):** Relaxing GitHub's fork-approval setting (for example to first-time contributors only) is a separate maintainer security decision and is not changed automatically here. Confirm the live value in **Settings → Actions → General → Fork pull request workflows from outside collaborators** and record any policy change with owner and date on #467.

No approval is required. That means a review summary alone does not stop a merge, even with **Request changes**. Only an open line comment or a red check holds a PR. So:

- **To block a PR**, leave each P0, P1, or P2 problem as a line comment and choose **Request changes**. Do not resolve your own thread until the fix is pushed.
- **Authors** resolve a thread only after fixing it or after the reviewer agrees. Never resolve a thread just to get the PR merged.
- **When a fix lands**, check the new commits, resolve your threads, and submit a new review.

Other rules:

- Anyone can comment, approve, or request changes. Every review helps.
- You cannot approve your own PR.
- Maintainers turn on auto-merge with `gh pr merge <number> --squash --auto`, or the **Enable auto-merge** button. The queue keeps the branch up to date and merges it when green. Do not merge by hand around the queue.
- Questions about the queue go in the [discussion](https://github.com/orgs/flisk-sh/discussions/2998).
