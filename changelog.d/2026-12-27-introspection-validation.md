## [Unreleased — check the identity provider's token answer (#1693)]

### Security

- A token introspection answer is now accepted only when `active` is a boolean; any other shape counts as inactive.
