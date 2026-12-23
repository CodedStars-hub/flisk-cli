# ADR: One changelog file per pull request

**Status:** Accepted
**Date:** 2026-12-23

## Context

Every change for users added a line at the same place in `docs/CHANGELOG.md`, under "Unreleased". Whoever merges first breaks all the others.

On 2026-12-23, 11 open contributor pull requests conflicted with `main`. All 11 conflicted in that file, and for 10 it was the only conflict. Of the 171 contributor pull requests opened since 2026-12-09, 139 edited it. These contributors had done nothing wrong and could not have prevented it.

The conflict bot of the organisation works only on branches of this repository, not on forks.

## Decision

1. A pull request adds its entry as a file of its own in `docs/changelog.d/`. Two pull requests then never touch the same lines. The folder sits next to `docs/CHANGELOG.md`, because this repository adds no new folders to its root.
2. The release moves these files into `docs/CHANGELOG.md` under the new version and deletes them (`scripts/changelog.mjs release`). The release notes, the npm package and the tag read the same files.
3. CI fails a pull request that adds lines to `docs/CHANGELOG.md` and prints the command that moves them: `node scripts/changelog.mjs move`. The command also resolves a merge that already conflicts there.
4. A branch that started before this rule is not checked until it takes in `main`, so no open pull request turns red by itself.
5. Correcting an old entry in `docs/CHANGELOG.md` stays allowed.

## Consequences

- The changelog conflict ends for every new branch. A branch that has one now needs one merge and one command.
- An entry is easy to forget, as before. The check does not ask for one, because many changes do not matter to users.
- Entries in one release are ordered by file name, not by merge time.
- An entry merged while a release runs stays for the next version. Before, it could end up under the version that did not contain it.

## Not chosen

- **`docs/CHANGELOG.md merge=union` in `.gitattributes`.** It keeps both sides without asking, so an entry can land under a version that is already released, and a wrong merge goes unnoticed.
- **[Changesets](https://github.com/changesets/changesets).** The same idea, but it also decides versions and writes `package.json`, which the release workflow does here.
- **[towncrier](https://towncrier.readthedocs.io/).** Its folder layout is used here. The tool needs Python in the release job and groups entries under headings that this changelog does not have.
- **Release notes from pull request titles only.** The release already lists them. Titles are written for reviewers, not for users.
