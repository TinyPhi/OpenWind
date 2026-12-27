## [Unreleased — `setup.sh` explains a leftover Zitadel volume]

### Fixed

- **`setup.sh` failed late when `.env.local` was gone but the Zitadel volume was not.** It now stops at the start, keeps the volume and says how to restore the file or start over. It also works when it is started from another folder.
