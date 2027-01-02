# Releasing

How to cut a release, build production images that carry its version, and find out which version a server runs.
**Owner:** whoever makes the release; a maintainer approves the tag.

Upgrading a server and going back to an earlier version will get their own runbook once both have been rehearsed
([#1737](https://github.com/TinyPhi/OpenWind/issues/1737)).

## Version numbers

Releases are tags on `main`, such as `v0.1.0`. While the first number is 0, raise the second number when something
changes for operators or API users, and the third for fixes only.

## Cut a release

1. From an up-to-date `main` with no local changes:

   ```bash
   pnpm release:prepare 0.1.0
   ```

   It stops if the version is not newer than the last release, if you are not at the latest `main`, or if CI has not
   passed for that commit. Otherwise it creates the branch `release/v0.1.0` and puts every fragment in `changelog.d/`
   and every unreleased section of `CHANGELOG.md` under one `## [0.1.0]` heading. It commits nothing.

2. Read the new section. Commit it as `docs(docs): release v0.1.0`, open a PR and have it merged.
3. Wait for CI to pass on `main` for the merged commit, then tag that commit:

   ```bash
   git fetch origin
   git tag -a v0.1.0 -m "OpenWind v0.1.0" <merged commit>
   git push origin v0.1.0
   ```

   Never move or reuse a tag that has been pushed. If a release is wrong, fix it and release the next version.

4. Publish the notes: `gh release create v0.1.0 --verify-tag`, with the changelog section as the text.

## Build production images

On the server, in the checkout:

```bash
git fetch --tags origin
git checkout v0.1.0
source scripts/release-env.sh     # prints: OpenWind v0.1.0 (<commit>)
DC="docker compose -f docker-compose.yml -f docker-compose.prod.yml"
$DC --profile bootstrap build     # includes the migration image
```

This makes `openwind-api:v0.1.0`, `openwind-worker:v0.1.0`, `openwind-web:v0.1.0` and `openwind-bootstrap:v0.1.0`.
Images of other versions stay on the server.

- **Source the script in every new shell before `build` or `up`.** Without it, Compose uses the name `unversioned`, so
  `up` would replace the running version with an `unversioned` build. The API logs a warning when it runs one.
- **Keep the previous version's images.** `docker image prune -a` deletes every image that no container uses, which
  includes them.
- **The web app's source comes from the checkout**, not from its image. Keep the checkout on the same tag as the images.
- `-dirty` at the end of a version means tracked files were changed on the server. Changes to `.env` do not count.

## Which version is a server running?

- **Platform admins:** the version and commit are at the top of the platform admin dashboard.
- **On the server:** `docker ps --format '{{.Names}} {{.Image}}'`, or the `API server starting` and
  `Worker process starting` lines in the logs.
- **From an image:** `docker image inspect --format '{{json .Config.Labels}}' openwind-api:v0.1.0`

`/health` and `/ready` are public, so they do not show it.
