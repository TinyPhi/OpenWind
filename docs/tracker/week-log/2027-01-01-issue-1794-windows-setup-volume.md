# 2027-01-01: Windows setup keeps the Zitadel volume (#1794)

- `scripts/setup.ps1` removed this checkout's Zitadel volume, and every user in it, when `.env.local` lacked
  `ZITADEL_MASTERKEY` or `ZITADEL_ADMIN_PASSWORD`. It now stops with the same advice as `setup.sh` and removes nothing.
- New keys are saved before Zitadel starts, so a run that fails there can be repeated. If only one of the two keys is
  there and no volume exists, it is kept and only the other is generated.
- `setup-external-zitadel.test.ts` runs the real script for both cases. Its `setup.ps1` half used to run on Windows
  only; it now runs wherever PowerShell 7 is installed.
- Checked with PowerShell 7.7.1 on macOS and a fake `docker`. Not run on Windows or in Windows PowerShell 5.1, which
  `setup.bat` uses.
