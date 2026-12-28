## [Unreleased — the OpenBao secret ID can be delivered as a file (#1275)]

### Security

- **`OPENBAO_SECRET_ID_FILE` keeps the AppRole secret ID out of the environment**, so `docker inspect`
  does not show it. Optional: add `docker-compose.secret-files.yml` to the production compose command
  (`docs/runbooks/openbao-secrets.md`). Existing deployments are unchanged.
