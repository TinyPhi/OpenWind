# Using OpenWind

**For:** anyone who works with requests and tasks in OpenWind: people who raise a request, and people (agents) who
handle them. No technical background needed.
**You end with:** you can sign in, raise a request, follow it, and work one through to the end, and you know what to do
when something is not visible to you.

OpenWind keeps **records** (a ticket, a job, a purchase request: whatever your organisation tracks) and moves them
through **workflows**: a fixed set of steps, each step with its own people who may act on it. This guide calls a record
a _ticket_ where it helps; your organisation may use another word.

What you can see depends on your **role**. Three matter here:

| Role                     | You are…                                      | You see                                                                                                |
| ------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **User** or **Customer** | A person who raises requests and follows them | Your own and assigned records; the menu has Dashboard, Records, Reporting, Users (read only), Settings |
| **Agent**                | A person who handles requests                 | The staff menu: Dashboard, Overview, Reporting, Workflows, Records, Users                              |
| **Administrator**        | A person who sets the organisation up         | Everything an agent sees plus an **Admin** section ([admin guide](openwind-for-admins.md))             |

You can see your role under your name in the profile menu.

## 1. Sign in

Your organisation gives you a **login link**. It looks like `https://<address>/login?org=<a code>`. Open it, check that
your organisation's name (and logo, if it has one) is shown, and choose **Login**. You are taken to the sign-in page of
your organisation's identity provider; sign in there with the username and password you were given.

- Use **the link you were sent**, not a bookmark of another address. After the first visit the browser remembers it.
- After signing in you land on **Dashboard**.
- If you see "You can't use OpenWind here", read the reason on the screen. "Your account hasn't been given access to
  OpenWind. Ask your organisation's admin" means you have no role yet; the administrator adds it.

If you were signed out for being idle, or the screen says your session has expired, just sign in again.

## 2. Raise a request

1. Open **Records** in the menu. You see one card per workflow, each with a count of your records. (A brand-new organisation has none until an administrator installs a template, and then says "No workflows exist in this tenant yet".)
2. On the workflow you want, choose **View Records →**, then the **+** button (titled "New …"). If the workflow is
   empty you see **Create the first one**.
3. Fill in the form. It has two tabs:
   - **Mandate**: the things that must be filled in. **Due Date** and **Remark** are required, and so is the title. If
     you leave one out, the form tells you ("Due Date and Remark are required.").
   - **Other**: optional details specific to this workflow.
   - **Assign To** is optional: choose a person (**User**) or a group (**Team**).
   - **Severity** says how urgent it is. You may add **Attachments**.
4. Choose **Create Ticket**. The new record opens.

## 3. Follow and work a record

A record page has the details on the side and the conversation in the middle.

- **Side panel:** State, Severity, Assigned to, Due date, Created, Last updated, Tags.
- **Tabs:** **Comments**, **History** (everything that happened, with who and when), **Sub-tasks**, **Linked**,
  **Access Requests**.
- **Comment:** type in the box ("Add a comment…"), press **Ctrl+Enter** or **Post**. Use **@** to mention someone, and
  **Attach files** to add a file. If you mention someone who cannot see the record, OpenWind asks whether to give them
  access (**Grant & post**).

### Moving a record to the next step

The top of the record page shows what **you** can do next, one button per step.

- A step that is ready is a button. Choose it and the record moves.
- A step that needs something says what ("Needs: …"). Its button opens a box that asks for each missing item (a file
  picker for a file) and any comment, then completes the step. A new file may first show "Waiting for the file scan to
  finish."
- A step you cannot take is greyed out with the reason, for example "Only the assignee can take this step."
- With no step for you, the page says who the record is waiting on, or "This record is complete. Nothing more to do."
- A sub-task still uses its **State** control.
- On a workflow board you can also **drag a card** to the next column. It only drops where the workflow allows you to
  move it.

### Changing the details

Assignee, due date and severity are edited right in the side panel. Who may change them: administrators, agents,
the workflow's own administrators and the person who created the record; the assignee may change the severity.
**Edit** (under **More actions**) is for the creator, agents and administrators. **Set Alert** and **Add Tag** are in
the same menu.

## 4. Find things

- **Records** shows your workflows. Open one to see its **board**: a column for each step, a card for each record.
- **Search by title…** at the top of a board narrows it. **Filters** adds date, source, severity, tag, and
  **Assigned to** (**Anyone** or **Unassigned**); **Clear all** resets them.
- **Dashboard** shows your tiles: **My Tickets**, **Due This Week**, **Overdue**, **At SLA Risk**, plus anything
  awaiting your approval. If people report to you, you can switch between **My View** and **Org View**.
- The **bell** shows notifications; **Mark all as read** clears them.

## 5. When you cannot see something

OpenWind only shows you records you are meant to see.

- **"You don't have access to this record"** with a **Request Access** button: ask for access and wait for someone with
  authority to approve it. A record in another organisation looks the same, on purpose.
- **"You have read-only access and cannot post comments"**: choose **Request Comment Access**.
- **A page sends you back to Dashboard:** it is for administrators.
- **"The overview is for admins and agents"**: the Overview page is not for your role.

## 6. Make it comfortable

Open **Settings** (bottom of the menu):

- **Appearance:** light or dark, and an accent colour.
- **Language:** English is the only language switched on at the moment; the others are listed as coming soon.
- Under **Organization**, administrators can set the organisation's default timezone.

When you finish, choose **Sign out** at the bottom of the menu.

## If something looks wrong

| You see                           | Try                                                                                            |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| "Your session has expired"        | Sign in again.                                                                                 |
| "Your trial has ended"            | Your organisation's trial is over. Contact whoever gave you access.                            |
| "This account has been suspended" | Contact support or your administrator.                                                         |
| A record you expected is missing  | You may be in another workflow, or without access. Check the filters, then **Request Access**. |
| You cannot move a record          | The next step belongs to a different role. Ask who owns it, or comment on the record.          |
