# ADR: `flisk ship` puts a project online

**Status:** Accepted on 2026-12-22 for step 1, as a hidden beta. Step 2 is proposed, and accepted when the pull request that builds it is merged.
**Date:** 2026-12-22

## Context

Flisk runs a project on your computer. [Ship](https://github.com/flisk-sh/ship) takes a public GitHub repository and gives it a public address. Nothing connects the two.

`AGENTS.md` ("Local-only by default") and `docs/scope.md` say Flisk never deploys and never calls a cloud API. This command changes that, so it needs a decision first.

What Ship does today, read from its code on 2026-12-22:

- It clones the **default branch** of a **public** GitHub repository. It never sees your local files.
- It runs on the user's own free sandbox providers.
- It stops an app 30 minutes after a deploy. A visit starts it again, with an empty database.
- A push to the default branch redeploys a live app.

So this is for showing work to someone. It is not production hosting.

## Decision

1. Add one command, `flisk ship`. It is the only command that puts anything online.
2. `flisk up`, `flisk export` and every other command stay as they are. Nothing deploys unless the user runs `flisk ship`.
3. The CLI holds no deploy logic. Ship does the work, so most changes need no CLI release.
4. Build it in two steps.
5. Keep it a hidden beta while the CLI command and the Ship website are being improved.

### The beta

- The command exists only while `FLISK_BETA_SHIP=1`. Without it, `flisk ship` is an unknown command, and help and shell completions do not mention it.
- `flisk login` and `flisk logout`, which step 2 needs, are in the same beta and use the same variable ([connectors ADR 0153](https://github.com/flisk-sh/connectors/blob/main/docs/adr/0153-flisk-login-opens-the-browser.md)).
- Beta users turn it on themselves, for example with `export FLISK_BETA_SHIP=1` in their shell profile. No server decides who is in the beta.
- The user docs and the changelog do not mention it. ship.flisk.si itself stays public.
- The code is in a public repository and in every release, so the beta is hidden, not secret.
- To release it: move `ship` from `cli/src/boot/beta.ts` into `cli/src/commands/registry.ts`, and update the docs listed under Consequences.

### Step 1: open Ship's page

```
$ flisk ship
Repository: octo/shop (public)
Warning: your latest changes are not on GitHub, so they will not go online.
Opening https://ship.flisk.si/?repo=octo/shop
```

- Ship's page already accepts `?repo=` and has the sign-in and the Deploy button. The CLI needs no account, token or new API.
- Before opening it, the CLI reads the `origin` remote and checks, with no credentials, that GitHub shows the repository publicly and that its default branch is at the local commit.
- It stops with a clear message when there is no GitHub remote or the repository is not public. It only warns about changes that are not on GitHub.
- `--no-open` prints the address and opens nothing. `--json` does the same in the usual machine envelope.

### Step 2: finish in the terminal

```
$ flisk ship
Repository: octo/shop
Approve it in your browser: https://account.flisk.si/waiting
Waiting for your approval... If that page shows an error, press Ctrl+C.
Deploying octo/shop...
Live: https://shop.flisk.sh/
```

- The CLI signs in and deploys through `connectors.flisk.si` (connectors ADR 0130, 0131 and 0153, ship ADR 0028).
- When nobody is signed in, a person in a terminal signs in first, the same way as with `flisk login`. A script or an agent gets step 1 instead: the address of Ship's page.
- Every deploy needs a yes on `account.flisk.si`, because the gateway runs a write only after the person approves it there. The gateway gives the CLI no answer to that, so the CLI looks at the project's newest deployment: a new one is taken as the yes. That can also be a deploy that somebody started on Ship's page at the same moment, so the CLI says "Deploying" and not "Approved". It stops waiting after 10 minutes, when the gateway drops the request.
- It checks progress at most every 10 seconds. If the deploy fails, it prints the last log lines and exits with an error.
- `--json` prints the result of the deploy in `data.deployment`, which is `null` when nobody is signed in. `--json` and `--no-open` open no browser; the address to approve is printed, with `--json` on stderr.
- `flisk mcp` gets no ship tool. Agents use the `ship` connector, which has its own approval.

## Naming

`flisk deploy` is already another name for `flisk up`, which is local. Next to `flisk ship` that will confuse people. Proposed: when it is used, `flisk deploy` says "This starts your app locally. To put it online, use `flisk ship`", and it is removed in the next major version.

## Options considered

| Option | Verdict |
| --- | --- |
| **A. `flisk ship`, in two steps (chosen)** | Step 1 is small and shows whether people want it before the sign-in work. |
| B. Only step 2 | Better to use, but waits for sign-in on the gateway, which is not built. |
| C. Upload local files | Matches what people expect, but Ship has no upload for source code, and local secrets could be sent by mistake. Look at it again after step 2. |
| D. A plugin system with `ship` as the first plugin | Much more to build, and it runs code straight from other repositories. Not needed for one command. |

## Consequences

- "Flisk never deploys" stops being true. The pull request that ends the beta must change it everywhere it is written: `AGENTS.md`, `docs/scope.md`, the README and the help text. The new line: "Flisk runs locally. Only `flisk ship` puts a project online, and only when you run it."
- The CLI depends on a Flisk site for the first time in a main command. When Ship is down, `flisk ship` fails and everything else works.
- Flisk's sites share a free daily request limit. On 2026-12-21 Ship answered error 1027 (limit reached) just before midnight UTC. The command must say "Ship is busy, try again later" in that case.

## To decide

Do we retire `flisk deploy` as another name for `flisk up`? It can wait until the beta ends.
