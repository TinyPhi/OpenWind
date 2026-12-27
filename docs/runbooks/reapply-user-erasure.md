# Re-apply past user erasures

Per-user erasure has learned to remove more references over time. A person erased earlier keeps the ones that were
added later: who applied a solution pack (#1714), and ids inside schedule rule templates (#1713). The erase route
cannot be called again for them, because they are no longer a member.

Run this straight after upgrading to a release that widens erasure: the erasure audit entries are removed after 90
days, and a person whose entry is gone can no longer be found. It reads who was erased from the erasure audit
entries, and runs the current erasure again for each of them.

On a server (`docker-compose.prod.yml`) the command goes through the secrets loader, because `exec` does not run the
container's entrypoint. With your usual compose files and env file in `$DC`:

```bash
# Dry run: changes nothing and lists the people it would cover.
$DC exec ow-backend node /app/packages/openbao-deploy/src/bao-env-loader.mjs node dist/scripts/reapply-user-erasure.js
# Apply.
$DC exec ow-backend node /app/packages/openbao-deploy/src/bao-env-loader.mjs node dist/scripts/reapply-user-erasure.js --apply
```

On the default development stack:

```bash
docker compose exec ow-backend pnpm exec tsx apps/api/src/scripts/reapply-user-erasure.ts
docker compose exec ow-backend pnpm exec tsx apps/api/src/scripts/reapply-user-erasure.ts --apply
```

Add `--tenant <uuid>` to limit either run to one organisation. Running it twice is safe.

`skippedMembers` lists people who were erased and are members again, usually because removing their sign-in failed. The
script leaves them alone: check with the organisation, then erase them again from the app if the request still stands.

`failed` lists people whose erasure threw; nothing of theirs changed, and the script exits with status 1. Fix the cause
shown in the log and run it again.
