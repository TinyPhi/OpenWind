# Plugin SDK: versioning and deprecation policy

**Status:** Proposed. Written for issue #1448 (ADR-011 OQ-2, owner decision of 2026-12-23). The owner confirms or changes the choices
marked **Owner**; until then the document describes what the code does today and what is proposed. It binds nobody before the trigger
below.

**Trigger:** before a second external consumer is built against the SDK. Today every plugin is first-party, so nothing is blocked.

---

## What the SDK is today

`@platform/plugin-sdk` is a private workspace package (version `0.0.1`). It is not published. A plugin states which platform releases it
runs on in its manifest, and the platform checks that before install (`isPlatformVersionCompatible`). That check is the only versioning
mechanism in the code: there is no SDK version a plugin pins, and no deprecation marker.

## The public surface

The surface plugin authors build against, and therefore the surface this policy covers, is:

1. **The exports of `@platform/plugin-sdk`:** the types `PluginManifest`, `PluginPermission`, `SlotRegistration`, `PageRegistration` and
   `ValidatedPluginManifest`, the schema `PluginManifestSchema`, and the function `isPlatformVersionCompatible`.
2. **The manifest format**, field by field: `id`, `name`, `version`, `platformVersion`, `permissions`, `requires`, `migrations`, `routes`,
   `hooks`, `jobs`, `ui` (`remote`, `slots`, `pages`), `onActivate`, `onDeactivate`, and what each means to the host.
3. **The permission strings** (`db:*`, `events:*`, `slots:*`, `api:*`, `ai:inference`, `files:read`, `files:write`) and what each grants.
4. **The names a plugin registers into**: the slot names and page paths the host offers.

Not covered: anything in the platform that is not exported, and the host-side loader for backend code, which does not exist yet (#644).
When that loader is built, the shape of the `routes`, `hooks` and `jobs` modules joins the surface in the same change.

## What counts as a breaking change

A change is breaking if a plugin that was valid and working before it can fail to install, fail to load or behave differently after it,
without the author changing anything. Concretely:

| Breaking                                                                                          | Not breaking                                                     |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Removing or renaming an export, a manifest field, a permission string, a slot name or a page path | Adding an optional manifest field                                |
| Making an optional field required, or narrowing what a field accepts                              | Adding an export, a permission string or a slot                  |
| Changing what a permission grants, or what a host call returns, in a way a plugin could observe   | Widening what a field accepts                                    |
| Changing the `platformVersion` operators (`exact`, `>=`, `^`) or how they compare                 | A bug fix that makes the host do what this document already says |

A security fix may break a plugin when the alternative is leaving the hole open; it is announced as a security change, not as a deprecation.

## How it is numbered

- **Platform versions are what plugins compile against**, because a plugin declares `platformVersion`, not an SDK version. A plugin
  author reads one number.
- **Owner:** proposed rule: the SDK's public surface changes only in a platform **major** release; a **minor** release may add to it; a
  **patch** release never touches it. Plugins should declare `^X.Y.Z` (same major, at least this minor and patch). `>=` is allowed for a
  plugin that accepts the risk, and an exact version for one that must not move.
- Before platform `1.0.0`, **Owner:** proposed rule: breaking changes are allowed in a minor release but follow the deprecation steps
  below, so a plugin author always gets one release of notice.

## Deprecation

- **Period.** A deprecated part keeps working for at least **2 minor versions** after the release that deprecates it (the figure in #6).
  It is removed no earlier than the next major release.
- **How it is announced.** In the same pull request that deprecates it: a `### Deprecated` entry in the changelog fragment naming the
  replacement and the earliest removal version, and a `@deprecated` note on the export. A deprecated manifest field or permission string
  should produce a warning at install and activation, naming the replacement, and never a failure. The warning is not built; it
  comes with the first deprecation.
- **How it is removed.** The removal pull request links the deprecation entry, and goes in a major release.
- **Exception.** A security fix (above).

## Open points for the owner

- **Owner:** confirm the numbering rule above, in particular that the SDK has no version of its own until it is published.
- **Owner:** when the SDK is published (`docs/platform-vision.md` lists npm), decide whether it then takes its own semver, and how
  `platformVersion` relates to it.
- ADR-011 OQ-2 and the item on #6 should point here once this is accepted. ADR files are the owner's to edit.
