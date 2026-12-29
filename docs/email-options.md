# Choosing how OpenWind sends notification e-mail

In-app notifications (the bell and the inbox) always work. E-mail is optional, and `NOTIFICATION_PROVIDER` chooses who
delivers it. For login and secrets as well, see [Choose your services](choose-your-services.md).

| `NOTIFICATION_PROVIDER` | Who delivers                                                                                                     | Settings                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `service` (default)     | Your own service, which implements [the outbound contract](notification-outbound-contract.md)                    | `NOTIFICATION_SERVICE_URL`, and the `NOTIFICATION_ZITADEL_*` pair   |
| `novu`                  | [Novu](https://novu.co): Novu Cloud or one you host. It sends through the mail provider you connect to it (SMTP) | `NOVU_API_URL`, `NOVU_API_KEY` and, if you like, `NOVU_WORKFLOW_ID` |

With `service` and an empty `NOTIFICATION_SERVICE_URL`, ticket notifications stay in the app and no e-mail is sent. The
sign-in codes for platform admins need e-mail, so asking for one then fails.

The choice covers every e-mail OpenWind sends: ticket notifications, platform admin sign-in codes, and the key expiry
notices. WhatsApp alerts do not use it.

## Use Novu

1. In Novu, connect a mail provider: Integrations, then Email.
2. Set these where OpenWind reads its settings (`.env.local`, or your secrets manager):

   ```bash
   NOTIFICATION_PROVIDER=novu
   NOVU_API_URL=https://api.novu.co      # Novu Cloud in the US; https://eu.api.novu.co in the EU; or your own
   NOVU_API_KEY=                         # from Novu: API Keys
   APP_URL=https://openwind.example.com  # the button in the e-mail uses this address
   ```

   In production, both the API and the worker need them. With OpenBao, store them at the `backend` **and** `worker`
   paths. The address must be `https`, unless it is a service on the same Docker network, such as `http://novu-api:3000`.

3. Run `pnpm setup:novu`. It creates the workflow `openwind-notification`, which holds the e-mail template. If the
   workflow exists, it changes nothing, so you can edit the template in Novu. The command reads `.env.local`. If your
   settings are elsewhere, as in production, set the same `NOVU_*` values in the shell for this one command.
4. Restart the API and the worker, assign a ticket to a test user, and check that the e-mail arrives.

To use a workflow of your own, set `NOVU_WORKFLOW_ID` to its identifier. It gets four values: `subject` (plain text), and
`title`, `body` and `link`, which are already escaped for HTML. `link` is empty when there is nothing to open.
Sign-in codes use the same workflow, so do not let people switch it off.

## What to know

- **What Novu receives:** each person's user id and e-mail address, and the text and link of each notification, including
  platform admin sign-in codes. Novu Cloud is then a third party that processes personal data: add it to your
  sub-processor list ([client onboarding](client-onboarding.md)). Deleting a person in OpenWind does not delete them in
  Novu.
- **"Sent" means that Novu took the e-mail.** If the mail provider refuses it later, only Novu's activity feed shows it.
- **Retries:** a failed notification e-mail is tried again, up to 3 times, with the same id, so Novu can drop a second
  copy. A sign-in code is not retried: the person sees the failure and asks again.
