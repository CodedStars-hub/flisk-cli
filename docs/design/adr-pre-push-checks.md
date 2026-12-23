# ADR: Cheap checks run before the push

**Status:** Accepted
**Date:** 2026-12-23

## Context

Between 2026-12-09 and 2026-12-23, 61 CI runs of contributor pull requests failed. 28 of them (46%) failed only on a missing sign-off, on lint or on a `cli/dist` that was not rebuilt. In all 61, the sign-off was missing in 27, lint failed in 13 and `cli/dist` was stale in 7.

Each of these takes seconds to find. In CI it costs a full run, and for a fork also a new approval by a maintainer and another round of review. The CI bot that repairs lint and `cli/dist` cannot push to a fork.

A `.githooks/pre-push` existed. It ran only the Windows ratchet, stopped people without `pytest`, and nothing turned it on.

## Decision

1. `.githooks/pre-push` runs `scripts/pre-push.mjs`: sign-off, the changelog rule ([ADR](adr-changelog-files.md)), lint, `cli/dist` and the Windows ratchet. It looks only at what the push changes, needs no network and no Docker, and takes a few seconds.
2. Every failure prints the command that fixes it. A stale `cli/dist` is already rebuilt when the message appears.
3. `bun install` and `npm install` turn the hook on. They never replace hooks a person already has, and do nothing in CI.
4. A check that cannot run is skipped with a note. `git push --no-verify` skips all of them.
5. CI keeps every check and has the last word. The hook only makes its answer come earlier.

## Consequences

- A push that changes `cli/src` takes about ten seconds longer.
- A commit made on github.com or through its API never passes a local hook. That was so in 8 of the 27 failures where the sign-off was missing. CI still finds those. GitHub has a setting that asks for a sign-off on web commits; it is off today.
- Installing dependencies now changes `core.hooksPath` in the checkout. #371 removed an installer for this, because there were no hooks for it to install.
- Unit tests are not in the hook. They failed 17 of the 61 runs, but they take minutes and some depend on the machine.
- A new check belongs here only when it is fast, needs no network and has failed several pull requests.

## Not chosen

- **Husky or lefthook.** One more dependency for one line of `git config`.
- **Only the existing `pre-commit` setup.** It needs Python, runs `make test-shell` before each push and has to be installed by hand. It still works, and replaces this hook for people who choose it.
- **A bot that fixes forks.** It would need write access to other people's repositories.
