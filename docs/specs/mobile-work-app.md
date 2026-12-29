# OpenWind Work mobile app

> Android and iOS client for people asked to act on records: see my work, understand it, move it on.

status: draft
created: 2026-12-28
updated: 2026-12-28

---

## §G Goal

- A person with a phone signs in to their deployment, sees what waits on them, acts on it. No web app needed for that.
- Same build, Android and iOS, any deployment, any module. No per-module screens.
- Can be shown to someone quickly: installed on a phone, signed in to a sandbox, without a public store listing.

## §C Constraints

| constraint   | value                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| gate         | mobile ADR (human-written) accepted before implementation                                                                               |
| stack        | proposed: React Native (Expo), TypeScript, `apps/mobile`; ADR confirms                                                                  |
| imports      | only packages with no server dependency (e.g. `line-items`)                                                                             |
| auth         | OIDC code + PKCE, system browser, public native client, refresh token in Keychain / Keystore                                            |
| redirect     | claimed https link (App Links / Universal Links), no custom URL scheme; host compiled in, so publisher-owned, not the deployment's (T1) |
| authority    | server decides tenant, role, allowed steps, validation; app adds no rule of its own                                                     |
| network      | TLS only in release builds                                                                                                              |
| hosting      | self-hosted and hosted deployments; no deployment host built in                                                                         |
| builders     | AI-assisted first; people added on need                                                                                                 |
| out of scope | workflow / automation builders, analytics, admin, registration, offline writes, field capture                                           |
| out of scope | tablet layouts, biometric lock, parallel approval (#65)                                                                                 |

## §I Interfaces

| need               | route                                                     | state  |
| ------------------ | --------------------------------------------------------- | ------ |
| deployment details | public: issuer, native client id, scopes, min app version | new    |
| access check       | `GET /auth/access`                                        | exists |
| my work            | `GET /entities/my-tickets`                                | exists |
| record             | `GET /entities/:id`                                       | exists |
| next steps         | `GET /entities/:id/next-steps` (ADR-033)                  | exists |
| act                | `POST /entities/:id/transitions` (`idempotencyKey`)       | exists |
| history            | `GET /entities/:id/transitions/history`                   | exists |
| comment            | `POST /entities/:id/comments`                             | exists |
| files              | `/files`, `/entities/:id/attachments`                     | exists |
| notifications      | `/notifications`                                          | exists |
| push               | register / remove device; send from worker                | new    |

## §R Requirements

R1: connect to a deployment
✓ entering an address or scanning a code gets sign-in details from that server
✓ the details route needs no sign-in, is rate-limited and cacheable, and returns only issuer, client id, scopes and min app version
✓ unreachable, not OpenWind, or app too old: each shows its own message
✓ chosen deployment persists across restarts

R2: sign in and stay signed in
✓ sign-in page opens in the system browser; app never receives the password
✓ reopening the app within the session lifetime needs no sign-in
✓ refused access (no role, tenant unusable) shows the server's reason, stores no session
✓ sign-out, or a revoked session, removes tokens and cached records

R3: see my work
✓ list matches the web app's "my tickets" for the same person
✓ pull to refresh; empty, loading and error states are distinct

R4: understand a record
✓ shows fields the caller may see, history, comments, attachments
✓ shows state, who it waits on, and each step as ready, needs input or blocked, with the reason
✓ an unknown field type or reason code renders as text, never crashes

R5: act on a record
✓ a ready step completes in at most 3 taps from the record
✓ required inputs are collected before submit
✓ a retried submit after a lost response applies once
✓ a refusal (record moved on, condition not met) shows the reason and reloads the record

R6: comment and attach
✓ add a comment; attach a photo from camera or gallery, or a file
✓ scanning, blocked and failed uploads are each visible
✓ typed text survives a failed send

R7: be told when something needs me
✓ push on Android and iOS for the events that already notify the person; tap opens the record
✓ push text carries no field values
✓ no push after sign-out
✓ without push configured, the app works and the notification list still fills

R8: read without a connection
✓ last viewed list and records open offline, marked with their age
✓ actions are disabled offline, with the reason
✓ cache is encrypted on the device, key held in Keychain / Keystore
✓ cached data older than 7 days is removed, not shown (age proposed; T1 confirms)
✓ a record the server now refuses (not found or forbidden) is removed from the cache

R9: demonstrate
✓ a new phone reaches My work on a sandbox in under 5 minutes, from install
✓ Android: installable build without a store account; iOS: TestFlight

## §V Invariants

- no token, authorisation code, password or personal data in logs or crash reports
- tenant comes from the token, never from app input
- no module name or module-specific field in app code
- cached data belongs to one person and one deployment; a change of either empties it
- record data at rest on the device is encrypted and has a maximum age
- sign-out, a revoked session, or a 401 that a refresh does not fix empties the cache and drops the tokens
- erasing a person cannot reach a phone that is offline; the maximum age bounds what stays there
- an app version in people's hands keeps working: server changes to these routes are additive, or raise the min version

## §T Tasks

| id  | task                                                                                                                                                                                | phase | status | depends   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | --------- |
| T1  | mobile ADR: stack, sign-in and redirect host, discovery, push for self-hosted installs, cache age and erasure limit                                                                 | 0     | open   | —         |
| T2  | company Apple Developer and Google Play accounts                                                                                                                                    | 0     | open   | —         |
| T3  | confirm priority order below                                                                                                                                                        | 0     | done   | —         |
| T4  | `apps/mobile` skeleton in workspace, replaces `apps/android` scaffold                                                                                                               | 1     | todo   | T1        |
| T5  | deployment details route + native client registration                                                                                                                               | 1     | todo   | T1        |
| T6  | connect, sign in, sign out (R1, R2)                                                                                                                                                 | 1     | todo   | T4,T5     |
| T7  | my work and record with next steps (R3, R4)                                                                                                                                         | 1     | todo   | T6        |
| T8  | act on a record (R5) + first demo builds (R9)                                                                                                                                       | 1     | todo   | T7        |
| T9  | comment and attach (R6)                                                                                                                                                             | 2     | todo   | T7        |
| T10 | push: own spec (table with RLS, worker sender, relay; device tokens are personal data: erasure and its coverage guard, outbound data register, DPA wording, what a relay sees) (R7) | 2     | todo   | T1,T6     |
| T11 | offline read cache (R8)                                                                                                                                                             | 2     | todo   | T7        |
| T12 | CI for the app (maintainer: `.github/workflows/`)                                                                                                                                   | 1     | open   | T4        |
| T13 | public store release                                                                                                                                                                | 3     | open   | T2,T9,T10 |

phase gate: all unit + integration tests pass before advancing to next phase

priority if scope is cut (confirmed by the repository owner, 2026-12-28): R1, R2, R3, R4, R5, R9, R7, R6, R8

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
