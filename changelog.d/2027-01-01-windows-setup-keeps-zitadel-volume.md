## [Unreleased — setup on Windows no longer deletes the Zitadel users (#1794)]

### Fixed

- **`setup.bat` could delete every Zitadel user without asking.** When `.env.local` had lost its Zitadel keys, it removed the Zitadel database volume. It now stops, keeps the volume and says how to restore the file or start over, as `setup.sh` does.
- **A first Windows setup that failed while Zitadel started could not be repeated safely.** The new keys are now saved before Zitadel starts, so you can simply run setup again.
