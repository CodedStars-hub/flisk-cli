# Disabled workflows

GitHub only runs files in `.github/workflows/`. Everything here is switched off on purpose.
`ci.yml` (it provides the required checks "PR summary review" and "Summary") and the release workflows (`release-candidate.yml`, `release-binaries.yml`, `sign-release.yml` and the two they call) are active.

To turn one back on, `git mv` it into `.github/workflows/`.
`dependabot.yml.disabled` goes back to `.github/dependabot.yml`.

`node scripts/check-workflows-readme.mjs` (run in CI by the `quick-checks` job)
keeps both lists honest: the active list must equal the files in
`.github/workflows/`, and the disabled table must list every file parked here.

## Active workflows

The files currently live in `.github/workflows/` are:

- `cancel-ci-on-merge.yml` — Cancels the CI runs still going for a pull request once it is merged.
- `ci.yml` — PR checks (quick checks, tests, PR summary review). It provides the
  required checks "PR summary review" and "Summary".
- `contributor-merged.yml` — Thank-you note when a community PR is merged.
- `discord-founding-role.yml` — Discord founding role bot.
- `discord-seat-restore.yml` — Restore founding Discord seats.
- `example-images.yml` — Builds changed example images on a push to main, in case a PR merged before its build finished.
- `gel.yml` — GEL.
- `main-autofix.yml` — Rebuilds a stale `cli/dist` after a push to main and opens a pull request with the result.
- `release-token-check.yml` — Every Monday, makes the flisk-gel App tokens the release jobs need and opens one issue when it cannot.
- `pr-bot.yml` — One job for the small PR bots, skipping bot authors: the fork PR CI approval notice (never checks out
  fork code; #467), one comment per PR saying whether it is ready to merge (#464), and area labels from changed paths,
  which also requests a review from `sb123sb123` for JavaScript/TypeScript PRs.
- `deploy-app-builder-mcp.yml` — Deploy the Build Me an App worker (build.flisk.si, mcp.flisk.sh) when a merge touches `workers/app-builder-mcp/`.
- `deploy-discord-bot-trigger.yml` — Deploy the hourly timer worker when a merge touches `workers/discord-bot-trigger/`.
- `publish-cli-image.yml` — Publish CLI image.
- `publish-golden-images.yml` — Builds, pushes and signs the golden base images when a push to main changes the engine.
- `publish-mcp-registry.yml` — MCP Registry listing.
- `rattle-toolchain.yml` — Bootstrap, publish and pin the Rattle toolchain that `--language rattle` images download.
- `rattle-toolchain-stage.yml` — One stage of that bootstrap, called by `rattle-toolchain.yml`.
- `release-binaries.yml` — Binaries and npm package.
- `release-candidate.yml` — Release candidate validation.
- `release-parity.yml` — Binary release tag parity check.
- `sign-release.yml` — Sign an existing release.

## Disabled workflows

67 files are currently parked [in this directory](.). No per-file reason for being disabled is
recorded in the repo, so the table lists each file with the workflow name it
declares, so a reader can tell what it is. Do not invent a reason when adding
a row; if a reason is known, write it in the file itself or in the PR that
parks it.

| File | Workflow name |
| --- | --- |
| `agent-recovery-benchmark.yml` | 🧪 PR \| Agent recovery benchmark |
| `ai-conflict-buttons.yml` | 🤖 BOT \| AI \| Conflict buttons |
| `ai-review-buttons.yml` | 🤖 BOT \| AI \| Review buttons |
| `ai-spec-buttons.yml` | 🤖 BOT \| AI \| Spec buttons |
| `benchmarks.yml` | 🌙 NIGHTLY \| Perf \| Benchmarks report |
| `bug-hunt.yml` | 🌙 NIGHTLY \| 🔨 FALSIFIER \| Bug hunt |
| `byo-template-e2e.yml` | ♻️ REUSE \| E2E \| BYO template |
| `cancel-dead-queue-runs.yml` | 🤖 BOT \| CI \| Cancel dead queue runs |
| `ci-report.yml` | 📅 WEEKLY \| CI \| Report |
| `code-health.yml` | 📅 WEEKLY \| CI \| Code health |
| `codeql.yml` | 🔀 PR \| Security \| CodeQL |
| `competitor-gap-issues.yml` | 🤖 BOT \| Competitors \| Gap issues |
| `contributor-welcome.yml` | 🤖 BOT \| Community \| Contributor welcome |
| `dependabot-automerge.yml` | 🤖 BOT \| Automation \| Dependabot auto-merge |
| `dependabot.yml.disabled` | Dependabot config (goes back to `.github/dependabot.yml`, not a workflow) |
| `discord-release-post.yml` | Discord \| Post a release |
| `e2e-demo-kiri.yml` | 🎬 E2E \| Demo on Kiri |
| `e2e-examples.yml` | 🔀 PR \| E2E \| Examples gate |
| `e2e-journeys.yml` | 🔀 PR \| E2E \| Journeys |
| `e2e-platforms-hardware.yml` | 🔀 PR \| E2E \| Platforms hardware |
| `e2e-platforms-wsl2.yml` | 🛠️ MANUAL \| E2E \| Platforms WSL2 |
| `e2e-platforms.yml` | 🔀 PR \| E2E \| Platforms gate |
| `e2e-premium-endpoint.yml` | 🌙 NIGHTLY \| E2E \| Premium endpoint |
| `e2e-real-apps.yml` | 🌙 NIGHTLY \| E2E \| Real example apps |
| `e2e-resource-types.yml` | 🔀 PR \| E2E \| Resource types |
| `e2e-scale-enigma36.yml` | 🌙 NIGHTLY \| 🧬 ENIGMA \| 36 random resource mix |
| `e2e-scale-full.yml` | 🌙 NIGHTLY \| E2E \| ERP fixture scale |
| `e2e-scale.yml` | 🔀 PR \| E2E \| Scale |
| `e2e-windows-live-stack.yml` | 🪟 E2E \| Windows live stack |
| `e2e-windows-wsl2-docker.yml` | 🪟 E2E \| Windows live stack (hosted, WSL2 engine) |
| `gel.yml` | GEL |
| `hall-of-fame.yml` | 🤖 BOT \| Community \| Hall of fame |
| `issue-claims.yml` | 🤖 BOT \| Community \| Issue claims |
| `journey-map.yml` | 🤖 BOT \| Community \| Journey map |
| `merge-queue-watchdog.yml` | 🤖 BOT \| CI \| Merge queue watchdog |
| `nightly-adopters.yml` | 🌙 NIGHTLY \| E2E \| Real adopter repositories |
| `node-pins.yml` | 🔎 Report \| Node pins are current |
| `north-star.yml` | North star |
| `npm-downloads-graph.yml` | 🤖 BOT \| Community \| npm downloads graph |
| `oracle.yml` | 🌙 NIGHTLY \| 🧬 ORACLE \| Differential |
| `oss-score-gate.yml` | 🚀 PUSH \| CI \| OSS score gate |
| `package-lifecycle-smoke.yml` | 🚀 PUSH \| CI \| Packed CLI lifecycle smoke |
| `publish-existing-npm-to-github-packages.yml` | 🏷️ RELEASE \| Package \| Publish existing npm version to GitHub Packages |
| `publish-flisk-import.yml` | 🏷️ RELEASE \| Package \| Publish flisk-import |
| `publish-service-schema.yml` | 🏷️ RELEASE \| Package \| Publish service schema |
| `published-schema-drift.yml` | 🌙 NIGHTLY \| Schema \| Published service schema |
| `python-tests.yml` | 🔀 PR \| CI \| Engine Python tests |
| `red-job-tracker.yml` | 🤖 BOT \| CI \| Red job tracker |
| `refresh-image-digests.yml` | 🤖 BOT \| Automation \| Refresh image digests |
| `release-one-click.yml` | 🏷️ RELEASE \| Validation \| One click |
| `report-post-merge-failures.yml` | 🤖 BOT \| CI \| Report post-merge failures |
| `required-checks-drift.yml` | 🌙 NIGHTLY \| CI \| Required checks drift |
| `rerun-startup-failed-runs.yml` | 🤖 BOT \| CI \| Rerun startup-failed runs |
| `scoreboard.yml` | 📅 WEEKLY \| CI \| Scoreboard |
| `scorecard.yml` | 📅 WEEKLY \| Security \| Scorecard |
| `security-alert-issues.yml` | 🤖 BOT \| Security \| Alert issues |
| `security.yml` | 🔀 PR \| Security \| Scans |
| `service-json-chaos.yml` | 🔀 PR \| Chaos \| service.json |
| `shop-bench.yml` | 📊 CI \| Shop benchmark |
| `stalled-merge-queue.yml` | 🤖 BOT \| CI \| Unstall merge queue |
| `sync-flisk-skills.yml` | 🤖 BOT \| Automation \| Sync shared Flisk skills |
| `sync-llms-demos.yml` | 🤖 BOT \| Automation \| Sync llms demos |
| `typescript-compiler-benchmark.yml` | ⏱️ CI \| TypeScript Compiler Benchmark |
| `update-all-pr-branches.yml` | 🤖 BOT \| Manual \| Update selected PR branches |
| `update-pr-branches.yml` | 🤖 BOT \| Automation \| Keep PR branches current |
| `wolf-review.yml` | 🐺 Automation \| Wolf review |
| `zap.yml` | 🌙 Nightly \| Security \| OWASP ZAP |
