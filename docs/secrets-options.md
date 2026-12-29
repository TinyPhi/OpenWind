# Choosing where secrets live

OpenWind has two kinds of secrets:

- **Settings**, such as the database password. OpenWind reads them from environment variables, so any secrets
  manager that can fill environment variables works.
- **Connector and WhatsApp credentials**, which are saved inside OpenWind: connector credentials and each
  organisation's WhatsApp provider key. They are encrypted before they reach the database, and that needs OpenBao.

`SECRETS_PROVIDER` decides about the second kind. Set the same value on the API and the worker.

| Choice              | What you run      | Saved credentials                              |
| ------------------- | ----------------- | ---------------------------------------------- |
| `openbao` (default) | An OpenBao server | Encrypted by OpenBao                           |
| `none`              | Nothing extra     | Cannot be saved or used. Never stored in clear |

There is also `local`, for tests and development only. Its key is public, so production refuses it.

## What you lose with `none`

- **Connectors that need a credential do not work.** `pnpm credential:set` refuses to run. Incoming connector
  webhooks get a 503 answer, because their signature cannot be checked. Scheduled polls that need a credential fail.
  Outgoing deliveries fail, are retried for about a day, and end in the dead-letter list.
- **WhatsApp alerts are off.** OpenWind does not start with `NOTIFY_WHATSAPP_ENABLED=true`. Saving a provider key in
  Settings shows a message that this server cannot encrypt credentials.

Everything else works the same.

## Running with `none`

1. Set `SECRETS_PROVIDER=none` on the API and the worker.
2. Leave out every `OPENBAO_*` setting. In production a static `OPENBAO_TOKEN` or an `http://` `OPENBAO_ADDR` is still
   refused. So `docker-compose.yml` on its own, which sets that address, cannot run as production.
3. Provide the other settings as environment variables. The production checks on them still apply.

`docker-compose.prod.yml` always uses OpenBao, so this choice is for deployments that fill the environment another way.

## Moving from `none` to `openbao`

1. Set up OpenBao with the [OpenBao secrets runbook](runbooks/openbao-secrets.md).
2. Set `SECRETS_PROVIDER=openbao` (or remove it) and the `OPENBAO_*` settings on the API and the worker.
3. Restart both.
4. Enter the credentials: connectors with `pnpm credential:set`, WhatsApp in Settings → Notifications.

Nothing has to be converted, because nothing was saved while `none` was on.

## Moving from `openbao` to `none`

Credentials saved earlier stay in the database, encrypted and unchanged, but nothing can use them. The API and the
worker log a warning when they start with `none`; neither checks whether saved credentials exist. The credentials work
again after you switch back, as long as the OpenBao server still has the same Transit key. Keep that key until you are
sure.

Before you switch:

- Let outgoing connector deliveries finish. One that ends in the dead-letter list is not sent again after you switch
  back.
- WhatsApp must be turned off. OpenWind then sends nothing, but it also cannot pass a person's opt-out on to the
  provider. It logs each one that it skips.
