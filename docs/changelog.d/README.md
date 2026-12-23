# Changelog entries

Does your change matter to someone who uses Flisk? Add one file here, named after your branch or issue:

```bash
echo '- `flisk up` no longer asks twice for the same port (#123).' > docs/changelog.d/123-port-question.md
```

- Start each entry with `- `. Write what changed for the user, not how.
- Do not edit [docs/CHANGELOG.md](../CHANGELOG.md). A release moves these files into it and deletes them.
- Did you already edit it, or does it conflict? Run `git merge origin/main` (use the name of your flisk-sh remote), then `node scripts/changelog.mjs move`, then commit with `git commit -s`.

Why: [docs/design/adr-changelog-files.md](../design/adr-changelog-files.md).
