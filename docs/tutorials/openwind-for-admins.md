# OpenWind for administrators

**For:** the person who sets an organisation up in OpenWind and keeps it running day to day.
**You need:** an **Administrator** login, and (for adding people) access to your organisation's identity provider
console. Read [Using OpenWind](using-openwind.md) first; this guide covers only what an administrator adds.
**You end with:** people with the right roles, a workflow that fits your process, automations and on-call cover, and
an idea of where to look when something is wrong.

Administrators see an **Admin** section in the menu: **Analytics**, **Templates**, **Automations**, **System Logs**,
**API Keys**, **On-Call** and **Schedule Rules**. Everything below lives there or under **Users**, **Workflows** and
**Settings**.

## 1. Add people and give them roles

Users are **not** created inside OpenWind: they are created in your identity provider (Zitadel) and appear in OpenWind
once they have signed in.

1. Sign in to the Zitadel console as an organisation administrator.
2. Create the user (**New**): name, e-mail, a sign-in method, and mark the e-mail verified.
3. Give them a **role** on the OpenWind project: `user`, `agent` or `admin`. A person with no role is turned away with
   "Your account hasn't been given access to OpenWind".
4. Send them your organisation's login link (`/login?org=<code>`).

The **Users** page in OpenWind lists everyone with their login, e-mail and roles, with a search box. As an
administrator you also see **Open in Zitadel** (to edit a person there) and **Erase**, which removes a person's
personal data on request and asks you to confirm by name. It is never offered on your own row. **View org chart**
opens the organisation tree, if your organisation uses one.

The full steps are in [local-setup](../local-setup.md), "Adding users".

## 2. Start from a template

**Templates** lists ready-made modules (Helpdesk, CRM, HR, Reimbursements, Projects, Invoicing, Procurement and
others). Choose **Copy** on one, name the workflow, and OpenWind installs its record type, steps and automations into
your organisation. Installing the same template again does nothing: it is already there. Edit what you got in the next
step.

## 3. Shape a workflow

Open **Workflows**. To make a new one, choose **New Workflow** and give it a **Workflow name**, a **Plural name** and
an icon; OpenWind creates the workflow and the record type behind it, and opens the builder. Open an existing one with
its card. The builder has tabs:

| Tab                    | What you do there                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| **Settings**           | **Workflow Admins**, the **Starting Step**, **Sub-task Limits**, **State Override** and the danger zone |
| **Canvas**             | See the steps and routes as a diagram                                                                   |
| **Steps**              | The states a record can be in (**Add Step**)                                                            |
| **Actions**            | The moves between steps. Each has a **Route**, and **Who Can Do This**: a role, or blank for anyone     |
| **Details to Collect** | The fields on the record, and which are required                                                        |

Two things to know:

- An action can require a **comment** or certain **fields** before it happens; people see a box asking for them.
- **State Override**, when you switch it on, lets an administrator move a record to any step with a written reason,
  for repairs. It is recorded in the record's History.

Only administrators, the workflow's creator and its listed workflow administrators can open a workflow's settings;
everyone else sees "No access to this workflow".

## 4. Automate

**Automations** lists your rules. **New Automation** opens a four-step wizard: **Trigger** (what starts it),
**Conditions** (when it applies), **Actions** (what it does), and **Save**. Typical uses: assign a new record to the
person on call, notify someone when a record reaches a step, create a follow-up.

**Schedule Rules** (under Admin) create records on a recurring schedule, for example a weekly inspection ticket.

## 5. Teams, services and on-call

Under **On-Call** (in the Admin section) there are four tabs:

- **Teams:** groups of agents that work can be routed to.
- **Services:** the things your teams look after; a record can be tied to a service, optionally under a team.
- **On-Call Roster:** who is primary, backup and escalation cover, week by week.
- **Notification Policies:** which severities alert which channels, per team and workflow.

With these in place, an assignment to a team can resolve to whoever is on call.

## 6. Settings, keys and records of what happened

- **Settings:** **Organization** (the default timezone, which schedule rules use), **Notifications** (switch outbound
  notifications on or off) and **Templates** (show or hide templates), alongside the personal appearance and language
  options everyone has.
  If the people who raise requests are outside your organisation, turn off showing members' details under
  **Organization**: plain users then see other members' names only, in member lists, the org chart, records, history
  and notifications. Where a member's stored name is an e-mail address, "Member" and four characters are shown
  instead (in notification text, to every recipient). Text that people type is shown as written (comments, field
  values, alert notes and rule-written notifications), and notifications already sent keep their text.
- **Settings → Data Register:** the flows that send personal data to endpoints your administrators installed, for
  data-protection requests. Export it as CSV or JSON.
- **API Keys:** create keys for other systems (name, scopes, expiry), see when each was last used, and **Revoke** one.
  An **API Access Logs** tab shows outside use.
- **System Logs:** system activity and audit logs for your organisation, newest first.
- **Overview, Reporting and Analytics:** dashboards of workload, performance and trends. **Reporting** embeds detailed
  reports (**Explore Detailed Report →**) where reporting is switched on for your installation.

## 7. Keeping an eye on it

A short routine:

1. **Overview** each morning: anything overdue or at SLA risk.
2. **Users** when someone joins or leaves: add or remove the role in Zitadel, and use **Erase** only for a data
   request.
3. **On-Call Roster** weekly: no gap in cover.
4. **API Keys** monthly: revoke keys nobody uses.

## Platform administrators

A **platform administrator** is a different person: they run the product itself, not one organisation. They sign in at
`/platform-admin/login`, confirm with an e-mailed code, and use a dashboard to create, reset, extend and delete demo
organisations ("sandboxes"). If that is your job, read [Prepare a demo machine](demo-machine-setup.md) and
[Accounts and sign-ins](accounts-and-sign-ins.md).
