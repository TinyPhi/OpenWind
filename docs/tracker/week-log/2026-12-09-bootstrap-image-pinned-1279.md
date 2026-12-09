# 2026-12-09 — The bootstrap image's tooling is pinned (#1279, ADR-023 OQ-8)

`Dockerfile.bootstrap` builds the image that creates secrets and seeds the database. It installed `pnpm`, `tsx` and `turbo` with an unpinned `npm install -g` and ran `pnpm install --no-frozen-lockfile`, so a rebuild could silently pick up different versions in the most sensitive image we have.

## Done

- **pnpm** comes from the `packageManager` field in `package.json` through `corepack enable`, as the api and worker images already do: 11.13.0, with its hash.
- **`tsx` and `turbo` are no longer installed globally.** The workspace's `node_modules/.bin` is on `PATH`, so a bare `tsx` (the production override runs `command: ["tsx", "scripts/bootstrap.ts"]`) is the lockfile's 4.22.4. Nothing in the image called a bare `turbo`; the bootstrap script already uses `pnpm exec tsx` and says it avoids turbo.
- **`pnpm install --frozen-lockfile`**, so the dependency set is exactly the lockfile's.
- `HUSKY=0` and an `ARG NODE_VERSION=22`, matching the other Dockerfiles.

## Checked

- **I built the image and ran it:** pnpm 11.13.0, tsx 4.22.4 at `/app/node_modules/.bin/tsx`, Node 22.23.5, `packages/config/dist/index.js` built, and no globals beyond corepack and npm.
- **A regression test** in `packages/openbao-deploy` (`check-bootstrap-image.ts`, 12 tests): refuses a global install in any spelling (`npm install -g`, `npm i --global`, `tsx -g`, `pnpm add -g`, a command split over lines), an install that is not frozen, and a file without corepack or the PATH entry; ignores comments. With the old Dockerfile put back, the real-file test fails.
- openbao-deploy suite: 89 tests pass; typecheck and lint clean.

## Left alone

- The base image is `node:22-alpine`, a floating minor of Node 22, like the api and worker images. Pinning it by digest is a different, larger decision and not what OQ-8 asks for.
- ADR-023's OQ-8 row still says "Deferred — tracked in #1279"; #1287 edits that row, so it is updated once both merge.
