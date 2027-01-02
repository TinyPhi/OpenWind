# Choosing where secrets live

OpenWind has two kinds of secrets:

- **Settings**, such as the database password. OpenWind reads them from environment variables, so any secrets
  manager that can fill environment variables works.
- **Credentials saved inside OpenWind**: connector credentials, each organisation's WhatsApp provider key and the signing
  secrets of event subscriptions. They are encrypted before they reach the database, and that needs OpenBao.

`SECRETS_PROVIDER` decides about the second kind. Set the same value on the API and the worker.

| Choice              | What you run      | Saved credentials                              |
| ------------------- | ----------------- | ---------------------------------------------- |
| `openbao` (default) | An OpenBao server | Encrypted by OpenBao                           |
| `none`              | Nothing extra     | Cannot be saved or used. Never stored in clear |

There is also `local`, for tests and development only. Its key is public, so production refuses it.

## What you lose with `none`

- **Connectors that need a credential do not work.** `pnpm credential:set` refuses to run. Incoming connector
  webhooks get a 503 answer, because their signature cannot be checked. Scheduled polls that need a credential fail.
  An outgoing delivery goes to the dead-letter list without a retry.
- **WhatsApp alerts are off.** OpenWind does not start with `NOTIFY_WHATSAPP_ENABLED=true`. Settings does not show the
  form for a provider key.
- **Event subscriptions cannot be created.** Each one needs a signing secret, so the request gets a 409 answer.

Everything else works the same.

## Running with `none`

The API and the worker refuse to start with `none` while any organisation has a connector or WhatsApp credential
or an event subscription saved, because nothing could use it. A new installation has none.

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
   Create event subscriptions again.

Nothing has to be converted, because nothing was saved while `none` was on.

## Moving from `openbao` to `none`

Remove every saved credential first, or the API and the worker will not start. While the server still runs with
`openbao`:

1. Let outgoing connector deliveries finish.
2. WhatsApp: each organisation's admin removes the provider key in Settings → Notifications. After the switch OpenWind
   cannot pass a person's opt-out on to the provider, so let open opt-outs finish first.
3. Connectors: there is no command for this yet. Back up the database, then run this as the database owner. It deletes
   the saved connector credentials of **every** organisation and cannot be undone:

   ```sql
   UPDATE connector_credentials SET secrets = '{}'::jsonb WHERE secrets <> '{}'::jsonb;
   ```

4. Event subscriptions: each organisation's admin deletes them, disabled ones too, with `DELETE /event-subscriptions/{id}`
   in the API. Deliveries still waiting for a deleted subscription are not sent.
5. Turn WhatsApp off (`NOTIFY_WHATSAPP_ENABLED`), set `SECRETS_PROVIDER=none` and restart both.

If one refuses to start, credentials are still saved. Set `SECRETS_PROVIDER` back to start it again: the check changes
nothing, so the credentials still work.
