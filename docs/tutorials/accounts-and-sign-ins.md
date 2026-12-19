# Accounts and sign-ins: who is who

**For:** anyone who has set up OpenWind on a laptop and now faces several logins and does not know which one to use.
**You end with:** a clear idea of each account, where it signs in, where its password lives, and how to recover it.

A running OpenWind has more kinds of account than you would guess, because three systems each have their own:

- the **identity provider** (Zitadel), which holds every login and is administered in its own console;
- the **platform-admin dashboard** inside OpenWind, used to create demo organisations ("sandboxes");
- each **organisation** (a sandbox, or the default one that setup creates), with its own people.

None of these passwords is written in this repository, apart from the development defaults for `owAdmin` and `owUser` that the README lists. The table says where each one comes from.

## The accounts

| Account                         | What it is                                                                                                                            | Signs in at                                                                                                           | Where its password comes from                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owZitadelAdmin@openwind.local` | Administrator of the identity provider. Creates and edits logins, roles and keys. Never uses OpenWind itself.                         | The Zitadel console: `<zitadel address>/ui/console` (usually `http://localhost:8080/ui/console`)                      | Printed by `setup.sh` when it finishes. It is also set in the Zitadel compose file, `../zitadel/docker-compose.yml`, in your clone's parent folder. |
| `owAdmin` and `owUser`          | Two ordinary logins in the **default organisation** that setup creates: one admin, one plain user. For trying the app, not for demos. | The app: `<app address>/login` (usually `http://localhost:3001/login`)                                                | Printed by `setup.sh`; the development defaults are also listed in [local-setup](../local-setup.md).                                                |
| `demo.operator`                 | The **platform-admin operator**: the person who creates, resets and deletes sandboxes.                                                | `<app address>/platform-admin/login`                                                                                  | Printed **once** by `pnpm demo:instance-standup`, when it creates the user. Lost? See "Lost a password" below.                                      |
| `ow-provisioning`               | A **service account**, not a person. Lets OpenWind create the identity-provider organisation and logins for a new sandbox.            | It never signs in.                                                                                                    | It has a key, not a password. The key is a line in `.env.local` (`ZITADEL_PROVISIONING_KEY_JSON`); `pnpm demo:instance-standup` writes it.          |
| The sandbox's accounts          | The logins created with a sandbox: an administrator and ordinary users. Their names are shown in the dashboard.                       | The sandbox's own link, `<app address>/login?org=<login key>`. The dashboard shows the link in the sandbox's details. | Shown **once** when the sandbox is ready, on the same screen as the _Download CSV_ button. Copy or download them then.                              |
| A demo pack's people (personas) | Named people in a pack, such as a manager or a field worker. They are accounts of a sandbox, loaded with the pack.                    | The same sandbox link as above.                                                                                       | The same sandbox credentials. `pnpm demo:apply --grant-roles` gives them the role their part of the demo needs.                                     |

If you only remember one rule: **a person in a sandbox signs in through that sandbox's link; the operator signs in
through the platform-admin page; only the identity-provider administrator uses the console.**

## Which sign-in page do I use?

| I want to…                                                  | Go to                                 | Sign in as                  |
| ----------------------------------------------------------- | ------------------------------------- | --------------------------- |
| Create, reset, extend or delete a sandbox                   | `<app address>/platform-admin/login`  | the operator                |
| Show the demo as one of its people                          | `<app address>/login?org=<login key>` | that person                 |
| Try the app without a sandbox                               | `<app address>/login`                 | `owAdmin` or `owUser`       |
| Add a person, reset a password, change a role, delete a key | `<zitadel address>/ui/console`        | the identity-provider admin |

On a laptop the operator's one-time e-mail code is skipped: the stand-up script switches on a development-only bypass
that the configuration refuses in production.

## Lost a password

You do not need e-mail for any of these. An identity-provider administrator can set a password directly.

1. Sign in to the Zitadel console as the identity-provider admin (first row of the table).
2. Open **Users** and find the person. A sandbox's people live in that sandbox's own organisation: switch organisation
   in the console first (the organisation selector at the top).
3. Open the user, open the **Password and Security** tab, and use the edit (pencil) icon on the **PASSWORD** card
   (it has no text label). Choose a password and untick _User must change password_, so that nobody is asked to
   change it in the middle of a demo. The **Actions** menu at the top of the user page only offers Deactivate and
   Delete User.
4. Tell the person, and write it on the [presenter card](presenter-card-template.md), which stays outside the
   repository.

Two exceptions:

- **The operator.** If the user does not exist at all, run `pnpm demo:instance-standup` again. It is safe to repeat and
  prints the new password once.
- **The identity-provider admin.** You cannot reset it from inside the console without signing in as it. Its password
  is in the Zitadel compose file mentioned in the first row and in the output of `setup.sh`, so keep a copy somewhere
  private. If both are gone, ask whoever runs your Zitadel (see the Zitadel documentation for recovering the first
  instance administrator).

## What you should never do

- Never write a password into the repository, a ticket or a chat. The presenter card is filled in on paper or in a file
  **outside** the repository.
- Never reuse one password across prospects. A sandbox's credentials are made for that sandbox only.
- Never switch the operator's MFA bypass on for a server that other people can reach. The stand-up script refuses to,
  and the configuration refuses it in production.
- Never delete `ow-provisioning`'s key from the console unless you also run the stand-up again; creating a sandbox
  fails without a valid key.

## See also

- [Prepare a demo machine](demo-machine-setup.md), where the operator and the key are created.
- [Present a demo](presenting-a-demo.md), for signing each person in during a meeting.
- [local-setup](../local-setup.md), "Adding users" and "A demo instance on a laptop", for the full detail.
