# Lab 1: Check your machine

**Goal:** know that Docker, Tilt, and your ports are ready before you build anything.
**Time:** 5 minutes. **Next:** [Lab 2](02-create-a-project.md).

## Steps

1. Check that Flisk is installed:

   ```bash
   flisk --version
   ```

   You should see a version number such as `1.4.0`.

2. Run the readiness check:

   ```bash
   flisk doctor
   ```

## You should see

A list of checks, each starting with a symbol:

```text
✓ Ingress ports 80/443 are free for Traefik
✓ Docker daemon is running
✓ Tilt v0.37.7, built 2026-08-15 is available
✓ Docker Compose plugin available
✓ Dev ports bind to 127.0.0.1 (this machine only)
○ Not in a project - skipping Bun check
...
✓ Doctor passed. Next: flisk project example
```

Your versions and numbers will differ.

| Symbol | Meaning |
| --- | --- |
| `✓` | Ready. |
| `⚠` | A warning with a `Fix:` line. Read it, but you can often continue. |
| `○` | Skipped. For example, the Bun check waits until you are inside a project. |
| `✗` | A problem you must fix before `flisk up` will work. |

When something must be fixed, doctor lists one command per problem under `Fix first`, most blocking first. Warnings never go there: their commands are listed under `Warnings`, and a run with only warnings ends with `⚠ Doctor passed with 1 warning.` and exit code 0. With any `✗`, for example when Docker or Tilt is missing, it ends with exit code 1.

## What just happened

`flisk doctor` looked at your machine only. It checked that Docker is running, that Tilt exists, that the ports Flisk wants are free, and that Docker can create networks. It changed nothing.

If port 80 is taken, Flisk picks another port by itself and prints it when you start. You can force one later with `FLISK_HTTP_PORT`.

## Ask your AI agent instead

```text
Run flisk doctor, explain every warning and error in plain words, and fix what you can. Then tell me if I am ready to start a Flisk project.
```

## Checkpoint

- [ ] `flisk --version` prints a version.
- [ ] `flisk doctor` has no `✗` lines.

## Stuck?

- **`flisk: command not found`:** run `npm install -g @flisk-sh/flisk`, then open a new terminal.
- **`Docker is not installed`:** install it, then run `flisk doctor` again. The short lesson [Install Docker and check it](https://learn.flisk.si/courses/docker/install-and-check) shows how.
- **`Docker daemon is not running`:** start Docker Desktop (or your Docker engine) and run `flisk doctor` again.
- **`Tilt CLI not found`:** run the install command that doctor prints, then open a new terminal. If it is still not found, see [Fix the common Tilt errors](https://learn.flisk.si/courses/tilt/fix-common-errors). To install it step by step, see [Install Tilt and check it](https://learn.flisk.si/courses/tilt/install-and-check).
- **Two Flisk installs warning:** keep one. Remove the others or run `flisk upgrade`.
