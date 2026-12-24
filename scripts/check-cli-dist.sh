#!/usr/bin/env bash
# Fails when cli/dist or cli/src/commands/command-specs.generated.ts does not match
# what `npm run build` produces from cli/src (#466).
# Run after building (CI does this in the "📦 Pack CLI and published package smoke test"
# job in .github/workflows/ci.yml; locally use `npm --prefix cli run check:dist`, which
# builds first). cli/dist is gitignored, so new compiled files only show up with
# --ignored and need `git add -f`.
set -euo pipefail

cd "$(dirname "$0")/.."

changes="$(git status --porcelain --ignored -- cli/dist cli/src/commands/command-specs.generated.ts)"
if [[ -z "$changes" ]]; then
  echo "cli/dist is up to date."
  exit 0
fi

printf '%s\n' "$changes"

# A pull request from a fork that leaves the compiled files alone passes: main-autofix.yml rebuilds them on main after the
# merge. One that does change them must match the build, or compiled code nobody can read in review would reach main.
# FORK_BASE is the commit the pull request merges into (ci.yml sets it for forks only).
if [[ -n "${FORK_BASE:-}" ]] && git diff --quiet "$FORK_BASE" HEAD -- cli/dist cli/src/commands/command-specs.generated.ts; then
  echo "::notice::cli/dist is behind cli/src. Nothing to do: a bot rebuilds it on main after the merge."
  exit 0
fi

cat >&2 <<'MSG'

::error::cli/dist is stale: it does not match cli/src.

To fix it in one command from the repository root:

  npm --prefix cli run build && git add -f cli/dist cli/src/commands/command-specs.generated.ts && git commit -s -m "Rebuild cli/dist" && git push

cli/dist is committed so a source checkout runs without a build step, and
the npm package's cli/dist-bundle is built from it. Use `git add -f` for new
files under cli/dist. If you hit a merge conflict in cli/dist or
command-specs.generated.ts, take main's copy and rebuild rather than hand-merging
(see .github/CONTRIBUTING.md#changing-the-cli-source).
From a fork you can also leave these files out of the pull request:
a bot rebuilds them on main after the merge.
MSG
exit 1
