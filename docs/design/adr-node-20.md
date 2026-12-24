# ADR: The CLI runs on Node 20

**Status:** Accepted
**Date:** 2026-12-24

## Context

The npm package needs Node.js 22.12 or newer and stops with an error on anything older. Some computers come with an older one that the user did not choose. E2B's have Node 20.9, so every `flisk` command in the Learn lessons failed there. [learn#197](https://github.com/flisk-sh/learn/pull/197) works around it: it installs Node 22 in the learner's home first, in about 7 seconds. Anyone else on such a computer still gets the error.

We packed 1.4.91, removed only the two version checks and ran it on Linux with Node 20.9.0:

| Tried on Node 20.9.0 | Result |
| --- | --- |
| `--version`, `--help`, `resource --help`, `status --json`, `doctor --json` | Work |
| `demo` without Docker | Services start, the website answers 200 |
| `project --yes`, `resource api --type backend`, `config verify --json` | Work, the project is valid |
| `mcp` (first message) | Works |
| `ui` (tried with the finished change) | Opens and closes |
| `up` with Docker and Tilt ([run](https://github.com/flisk-sh/flisk-cli/actions/runs/51685000086)) | Works: a backend, two frontends and the bundled example |
| `demo` with Docker | Its dependencies do not install: Prisma 7 needs Node 20.19 |
| macOS, Windows | Not tried |

What stands in the way:

1. **Two version checks**, in `cli/bin/flisk.js` and `cli/src/utils/cold-preflight.ts`.
2. **Commander 15** asks for Node 22.12. npm prints a warning, and refuses to install when `engine-strict` is on. Commander 14 asks for Node 20 and gets security fixes until 2027-05-29.
3. **Ink 8**, the library behind the terminal screens, calls `Promise.withResolvers` in one place. Node 20 does not have it, so a screen that reaches that call fails.
4. The bundle is built for `node22`.

Node 20 itself reached its end of life on 2026-04-30 and gets no security fixes. Node 22 ends on 2027-04-30.

## Options

ICE is impact × confidence × ease, each from 1 to 10. The scores are a judgement, not a measurement.

| Option | Impact | Confidence | Ease | ICE | Evidence |
| --- | --- | --- | --- | --- | --- |
| **A. Support Node 20.9 and newer** | 7 | 8 | 7 | **392** | The runs on Node 20.9.0 in the table above; [the script](../../scripts/e2e/oldest-node-smoke.sh) repeats them |
| B. Keep 22.12, and let each platform install a newer Node, as Learn does now | 3 | 9 | 9 | 243 | [learn#197](https://github.com/flisk-sh/learn/pull/197): 36 of 37 commands passed on a real E2B computer |
| C. Support Node 20.19 and newer | 2 | 9 | 7 | 126 | E2B has 20.9, below this minimum ([learn#197](https://github.com/flisk-sh/learn/pull/197)) |
| D. Keep 22.12, and let the launcher download a newer Node by itself | 6 | 5 | 3 | 90 | None, a guess |

C does not help on E2B, which has 20.9. D downloads and runs a program the user did not ask for.

## Decision

Option A.

1. The oldest supported version becomes 20.9.0, in `engines`, in both checks and in the text of the error.
2. Go back to Commander 14. Version 15 changed the default values of `--no-*` options and names the extra arguments in one error; Flisk keeps both as they are.
3. Add a small replacement for `Promise.withResolvers` that loads before Ink, and build the bundle for `node20.9`.
4. CI installs the packed CLI on Node 20.9.0 and runs `--version`, `doctor --json`, `project`, `resource`, `config verify`, a terminal screen and the demo without Docker. The check of the *published* package stays on 22.12 until a release with this change is out.
5. `flisk doctor` says that Node 20 no longer gets security fixes, as a warning. It does not fail.
6. Only running the CLI changes. Working on this repository, and the apps and images Flisk generates, stay on Node 22 or newer.
7. The pages that say 22.12 for users change in the same pull request. The contributor pages do not.

We drop Node 20 when Commander 14 stops getting security fixes (2027-05-29), or earlier if a dependency we need no longer runs on it.

## Consequences

- `npx @flisk-sh/flisk demo` works on computers with Node 20.9 or newer, with nothing to install first. On a Node that Prisma 7 refuses (older than 20.19), it runs the demo without Docker, also when Docker is there, and says why.
- A project that uses Prisma 7 still needs Node 20.19, because `bun install` runs Prisma's own check.
- After a release, Learn can remove its Node install step.
- We support a Node version that its own makers no longer fix. The warning in `flisk doctor` is there for that.
- Commander stays one major version behind until Node 20 is dropped.
- [The setup script for Windows](../../scripts/windows/setup-wsl.ps1) still installs Node 22, because a new computer should get a version that is maintained.
- The starters `langgraph`, `super-agent` and `tool-loop` ask for Node 22 in their own `package.json`. They still do.
