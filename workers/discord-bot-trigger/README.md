# Discord bot trigger

A Cloudflare Worker (`flisk-discord-bot-trigger`, maintained by the repository maintainers) that dispatches the [Discord badge bot](../../.github/workflows/discord-founding-role.yml) every **5 hours**, at minute 17 of UTC hours 00, 05, 10, 15 and 20. The timer itself fires once an hour (`crons = ["17 * * * *"]` in `wrangler.toml`), because it also starts Cilytics hourly and the badges build every 6 hours (UTC hours 00, 06, 12, 18).

**Active in production:** this Worker is the sole automated trigger for `discord-founding-role.yml` (5 `workflow_dispatch` runs/day, 5 billed GitHub Actions minutes/day because each job is rounded up to a minute). The workflow's own GitHub `schedule` trigger was removed because GitHub's cron did not fire reliably.

Every bot run sends `claims_only=false`, so it handles new claims and runs the tier/belt level sync. Every hour the Worker also starts the [Cilytics](https://cilytics.flisk.si/) collect in `flisk-sh/cilytics`, whose own hourly schedule did not fire either, and the build of [badges.flisk.si](https://badges.flisk.si/) in `flisk-sh/badges`, whose half-hourly schedule fired about every 6.5 hours ([ADR 0016 of flisk-sh/learn](https://github.com/flisk-sh/learn/blob/main/docs/adr/0016-badge-pages-appear-within-the-hour.md)). The Worker only dispatches; the Discord work stays in GitHub Actions, so the Worker stays far from its daily limits.

> To pause or stop the polling, remove the cron trigger in the Cloudflare dashboard or delete the Worker with `npx wrangler@4 delete`.

## Set up

A merge to `main` that touches this folder deploys it ([workflow](../../.github/workflows/deploy-discord-bot-trigger.yml)). To deploy by hand, from this folder:

```bash
npx wrangler@4 deploy
```

Then create a fine-grained GitHub token limited to `flisk-sh/flisk-cli`, `flisk-sh/cilytics` and `flisk-sh/badges` with **Actions: Read and write**, and store it:

```bash
npx wrangler@4 secret put GITHUB_DISPATCH_TOKEN
```

The token expires, and the bot stops being started when it does. Replace it the same way. Worker errors appear in the Cloudflare dashboard under this Worker's logs.

## Restore the seat list

The bot stops with an error when the registry issue is missing or incomplete, so it can never restart numbering at 1. To restore it, from the repository root:

```bash
DISCORD_BOT_TOKEN=... node scripts/restore-founding-registry.mjs > registry.md
```

It only reads Discord. It starts from `scripts/data/founding-seats.json` (the 30 seats on badges.flisk.si, built 2026-11-24), adds later claims and Discord ids from the bot's replies in `#start-here`, and keeps each holder's current tier and belt. It fails and names the seats if any cannot be matched; add their `"discord"` id to that file and run it again.

`registry.md` contains Discord ids. Create an issue titled "Founding Contributors: the first 100" with that file as its body and the `community` label, then delete the file. The hourly bot fails without posting until this issue exists.
