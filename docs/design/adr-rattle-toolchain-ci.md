# ADR: Building the Rattle toolchain on free GitHub CI

**Status:** Proposed
**Date:** 2026-12-20

## Context

`flisk resource --type backend --language rattle` needs a Rattle compiler. [anthropics/rattle](https://github.com/anthropics/rattle) publishes none, and only targets x86-64 Linux. Its README says a bootstrap takes four to six hours on 12 cores with 32 GiB of memory.

Flisk stays on GitHub's free plan. Standard runners cost nothing for a public repository, but a job stops after six hours, the free runner is small (swap has to stand in for memory), and every running job takes one of the organisation's concurrent slots from other checks. So CI time is still a scarce resource.

Nobody should have to build or upload the toolchain by hand.

## Decision

1. CI builds the toolchain from upstream source, one bootstrap stage per job, and publishes it as a release asset. The engine pins its URL and sha256 by pull request, which GitHub merges itself once the required checks pass.
2. A build has a name made of the upstream commit and a hash of the files that decide its content (`scripts/rattle/toolchain-key.mjs`). The same name is never built twice:
   - the release exists: only check it against the scaffolded backend (minutes);
   - the compiler artifact exists (kept 30 days, saved before packaging can fail): pack it again (minutes);
   - otherwise: bootstrap (hours).
3. The upstream commit is checked in (`scripts/rattle/rattle-commit`). It moves only on the monthly run or a manual one, and the pin pull request records it.
4. Pull requests do not run the build. Its scripts are unit-tested there, and `main` builds after the merge; a failure opens an issue.
5. A newer push waits for a running bootstrap instead of cancelling it.
6. Compiler artifacts are reused only from runs of this repository's own branches, never from a fork's.

## Consequences

- A change to the starter code, the smoke test or packaging costs minutes.
- A change to the bootstrap recipe, or a new upstream commit, costs a full bootstrap. At most one a month happens unattended.
- A new upstream commit ships without a person reviewing it. The build from source, the smoke test and the required checks are the only gates.
- Upstream fixes reach users up to a month late. A manual run is the shortcut.
- Anyone with write access to a branch can produce the compiler that a later run publishes. That is the same trust as merging a change to the workflow.
- If a single stage outgrows six hours, the stage has to be split. A larger runner (`RATTLE_RUNNER`) would also work but is not free.

## Not chosen

- **A third-party prebuilt image.** Several exist. Flisk would ship a compiler it did not build.
- **Building inside the user's Docker image.** Hours and 32 GiB on first `flisk up`.
- **A weekly build of upstream `main`.** Spends hours on commits nobody asked for.
- **`actions/cache` for the compiler.** Scoped to a branch, so a pull request's compiler could not be reused after merge, and it would compete with the dependency caches for 10 GB.
