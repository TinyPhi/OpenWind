# Browser walkthrough: a prompt for an AI browser agent

**For:** whoever wants the tutorials and the screens checked against each other by an AI agent that can drive a browser
(Gemini in Chrome, Antigravity, or Gemini CLI with a browser tool).
**You end with:** a `results.md` that says, step by step, whether each screen matches what the guides say, with
screenshots and the browser errors seen on the way.

Nothing here holds a password. You give the agent logins in the chat, not in a file.

## How to use

1. Start the stack and check `http://localhost:3001` answers. Use a **throwaway** stack: the run creates a few tickets
   (titles start with `QA-`) and may install the Helpdesk template.
2. Open an agent that can drive a real browser, take screenshots and write files (or paste its results back).
3. Paste everything between `=== PROMPT START ===` and `=== PROMPT END ===` into the agent.
4. When it asks, give it in the chat: `owAdmin` and `owUser` (the setup defaults), the operator `demo.operator` and its
   password, the Zitadel console admin, and a sandbox login link if you want section I. Whatever you do not have, it
   marks BLOCKED.
5. Read `results.md`. The "Differences" section is what to fix in the guides, or to file as issues.

Expectations in the prompt come from the UI source and its strings file, not from a screen. A DIFFERS result is as
useful as a FAIL: it points at a sentence in a guide to correct.

=== PROMPT START ===

You are a careful QA tester. Your job is to walk through a web application in a real browser, compare what you SEE with
what this script EXPECTS, and record the result of every step. You do not fix anything, you do not guess, and you do not
skip steps silently.

## The application

OpenWind, a workflow platform, running on this machine:

- App: http://localhost:3001 (sign-in is delegated to Zitadel at http://localhost:8080)
- Zitadel console: http://localhost:8080/ui/console
- Platform-admin sign-in: http://localhost:3001/platform-admin/login

Only use these addresses. Never visit any other site.

## Rules (read twice)

1. **Observe, do not interpret.** Copy visible text exactly, including capitals, punctuation and ellipses. Quote it in
   the results. If the screen differs from "Expected", the result is DIFFERS or FAIL, not PASS.
2. **Results:** PASS (matches), DIFFERS (works, but a label, order or detail differs from expected), FAIL (does not work
   or an error shows), BLOCKED (could not try: missing account, earlier step failed), SKIPPED (I told you not to do it).
3. **Do not change real configuration.** Where a step says "do not submit", press Cancel or close the dialog. Never
   click Delete, Erase, Revoke, Reset, End trial or "Create sandbox", unless a step says to. Never change anyone's
   password or role.
4. **You may create** only the test tickets named in section D (prefix every title with `QA-`). Nothing else.
5. **Credentials** come from me in the chat. Never write a password into the results, a screenshot name or a note. If a
   screenshot shows one, say so and do not save that screenshot.
6. **Retry at most once** per step (reload the page, try again). Record both outcomes if they differ.
7. **Collect problems as you go:** browser console errors (red) and any network request that returned 4xx or 5xx, with
   the step ID where you saw them.
8. **If an unexpected screen blocks you** (a login you do not have, a crash), stop that section, mark the rest of it
   BLOCKED with the reason, and continue with the next section.
9. Take a screenshot at every step marked 📷. Name it `<step ID>.png` (example `D4.png`).
10. When finished, write the results exactly as described under "Output".

## Output

Create a folder `results/` and in it:

- `results.md` with, in this order:
  1. **Summary:** date and time, browser and version, viewport, count of PASS / DIFFERS / FAIL / BLOCKED / SKIPPED.
  2. **Table**, one row per step: `ID | Result | Expected | Observed (exact text) | Screenshot | Note`.
  3. **Differences:** a bullet per DIFFERS or FAIL: step ID, expected, observed, and in one line why it matters to a
     user.
  4. **Console and network problems:** step ID, message or URL and status.
  5. **Not tested:** anything BLOCKED or SKIPPED and why.
- the screenshots.

If you cannot write files, print the same content in the chat, in the same order.

## Steps

### A. Sign in and the staff view (account: owAdmin)

| ID  | Do                                                                     | Expected                                                                                           |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A1  | Open http://localhost:3001/login in a fresh private window 📷          | A page with the text "Welcome back" and a button "Login"                                           |
| A2  | Press **Login**. Sign in to Zitadel as `owAdmin` (password from me) 📷 | You land in OpenWind on **Dashboard**                                                              |
| A3  | On the Dashboard note the tiles 📷                                     | Tiles "My Tickets", "Due This Week", "Overdue", "At SLA Risk"; a toggle "My View" / "Org View"     |
| A4  | Read the left menu                                                     | Dashboard, Overview, Reporting, Workflows, Records, Users, and at the bottom Settings and Sign out |
| A5  | Read the **Admin** section of the menu                                 | Analytics, Templates, Automations, System Logs, API Keys, On-Call, Schedule Rules                  |
| A6  | Open the profile menu 📷                                               | Your name, "Email", "Username", and the role "Administrator"                                       |
| A7  | Open the notification bell                                             | A list titled "Notifications" with "Mark all as read" (an empty list is fine)                      |

### B. The plain user view (account: owUser)

Sign out (bottom of the menu, **Sign out**), then sign in as `owUser`.

| ID  | Do                                                  | Expected                                                                         |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------- |
| B1  | After sign-in note the landing page and the menu 📷 | Dashboard; a shorter menu; no "Admin" section. Record the exact items            |
| B2  | Open the profile menu                               | Role shown as "User"                                                             |
| B3  | Go to http://localhost:3001/overview                | A message "The overview is for admins and agents." (or a redirect: record which) |
| B4  | Go to http://localhost:3001/admin/api-keys          | You are sent back to the Dashboard (the API keys are not shown)                  |
| B5  | Go to http://localhost:3001/records                 | A page titled "My Records" with one card per workflow and a count on each        |

### C. Templates (account: owAdmin; **creates data**: do this only if I confirmed this is a throwaway stack)

| ID  | Do                                                                                          | Expected                                                                                          |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| C1  | Open **Templates** 📷                                                                       | A page "Module Templates" listing templates such as Helpdesk, CRM, HRMS                           |
| C2  | On **Helpdesk**, press **Copy** 📷                                                          | A dialog asking you to name the workflow                                                          |
| C3  | Accept the default name and confirm. If Helpdesk is already installed, record what is shown | The template installs and a workflow appears under **Workflows** (or a clear "already installed") |

### D. Raise and work a request (account: owAdmin)

| ID  | Do                                                                                                  | Expected                                                                                                       |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| D1  | Open **Records** 📷                                                                                 | Cards, one per workflow, each with "View Records →", and a search box "Search workflows by name…"              |
| D2  | Open the Helpdesk card, then the **+** button (hover to read its title) 📷                          | A form headed "Create New Ticket in '…'" with tabs **Mandate** and **Other**                                   |
| D3  | On Mandate, list every field you see. Fill nothing. Press **Create Ticket** 📷                      | A refusal naming what is missing, including "Due Date and Remark are required."                                |
| D4  | Fill: title `QA-first request`, a due date, remark `QA run`, any severity, assign nobody. Create 📷 | The new record opens                                                                                           |
| D5  | On the record, read the side panel 📷                                                               | State, Severity, Assigned to, Due date, Created, Last updated, Tags                                            |
| D6  | List the tabs on the record page                                                                    | Comments, History, Sub-tasks, Linked, Access Requests                                                          |
| D7  | Write the comment `QA comment` and press **Post** (or Ctrl+Enter) 📷                                | The comment appears in the thread                                                                              |
| D8  | Open the **State** control and read the menu 📷                                                     | A menu headed "Move to…" listing next steps (or "No transitions available")                                    |
| D9  | Choose a next step and confirm any box that opens 📷                                                | The State changes. A box "Move to …" with a Comment field may open first                                       |
| D10 | Open the **History** tab 📷                                                                         | Entries for the creation, the comment and the state change, each with who and when                             |
| D11 | Open "More actions" and read the menu                                                               | Edit, Set Alert, Add Tag                                                                                       |
| D12 | Go back to the board (**Records** → Helpdesk) and read the columns 📷                               | One column per workflow step, your card in the column of its state                                             |
| D13 | Type `QA` in "Search by title…"; then open **Filters** and read it 📷                               | Only QA cards remain. Filters lists Date, Source, Severity, Tag, Assigned to (Anyone, Unassigned), "Clear all" |
| D14 | Create a second record titled `QA-private` the same way, then copy its address-bar URL              | Created. Keep the URL for section E                                                                            |

### E. Access limits (owAdmin created the record; owUser opens it)

| ID  | Do                                                         | Expected                                                                                                    |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| E1  | Sign in as `owUser`. Open the `QA-private` URL from D14 📷 | Either the record, or "You don't have access to this record" with a **Request Access** button. Record which |
| E2  | If E1 showed the access page, press **Request Access**     | A confirmation that a request was sent. Go no further                                                       |

### F. Settings (account: owAdmin)

| ID  | Do                                            | Expected                                                                                                    |
| --- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| F1  | Open **Settings** 📷                          | Sections for Appearance, Language, Organization; for admins also Notifications and Templates                |
| F2  | Open the Language options 📷                  | Eleven languages are listed; only English is selectable, the others are disabled with a "coming soon" badge |
| F3  | Switch Appearance to dark, then back          | The theme changes and changes back                                                                          |
| F4  | Read the Organization section; change nothing | A default timezone field                                                                                    |

### G. Administrator pages (account: owAdmin; look, do not save)

| ID  | Do                                                                        | Expected                                                                                                                          |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| G1  | **Users** 📷. Read the columns and buttons                                | Name, Login, Email, Roles, User ID; a search box; "View org chart"; per row "Open in Zitadel" and "Erase". **Do not click Erase** |
| G2  | **Workflows**, open any workflow 📷                                       | Tabs Settings, Canvas, Steps, Actions, Details to Collect                                                                         |
| G3  | In that workflow open **Actions**                                         | Each action shows a route and "Who Can Do This"                                                                                   |
| G4  | **Workflows** → **New Workflow**. Read the form, then Cancel 📷           | Fields "Workflow name", "Plural name", "Icon (emoji)" and a "Create Workflow" button                                              |
| G5  | **Automations** → New Automation. Walk to the last step without saving 📷 | Four steps: Trigger, Conditions, Actions, Save. Leave without saving                                                              |
| G6  | **On-Call** 📷                                                            | Tabs Teams, Services, On-Call Roster, Notification Policies                                                                       |
| G7  | **Schedule Rules** 📷                                                     | A page about creating tickets on a recurring schedule, with "New Rule". Do not create one                                         |
| G8  | **API Keys** 📷                                                           | A list with Name, Scopes, Created, Expires, Last Used, Revoke; a tab "API Access Logs". Do not create or revoke                   |
| G9  | **System Logs** 📷                                                        | A page "System Logs" with a search box ("Search logs…")                                                                           |
| G10 | **Overview**, **Reporting**, **Analytics** (one screenshot each) 📷       | Each loads. Record anything blank, an endless spinner or an error                                                                 |

### H. Phone width (account: owAdmin)

Set the viewport to 390 × 844 (browser developer tools, device mode).

| ID  | Do                                                                    | Expected                                                                            |
| --- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| H1  | Reload the Dashboard 📷                                               | No sideways scrolling; the menu is reachable (a menu button or similar). Record how |
| H2  | Open Records → the Helpdesk board 📷                                  | Usable: columns scroll or stack; no cut-off buttons                                 |
| H3  | Open a QA record and write a comment 📷                               | The comment box and **Post** are reachable without zooming                          |
| H4  | Open the create form 📷                                               | Every field reachable; buttons at least finger-sized (about 44 px)                  |
| H5  | Record every element that is cut off, overlaps or is too small to tap | List them with the step ID                                                          |

Return the viewport to normal.

### I. Platform-admin dashboard (account: demo.operator; needs the operator password from me)

Use a fresh private window.

| ID  | Do                                                                           | Expected                                                                                                                |
| --- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| I1  | Open http://localhost:3001/platform-admin/login 📷                           | A page "Platform Admin" with the text "Sign in with your platform-admin account."                                       |
| I2  | Sign in as `demo.operator`. Note whether a one-time code is asked for 📷     | On a laptop stand-up the code step is skipped and you reach the dashboard. If a code is asked, record it                |
| I3  | Read the dashboard 📷                                                        | Tiles "Sandboxes", "Active trials", "Expiring within 7 days", "Expired"; buttons Refresh, Create sandbox, Log out       |
| I4  | Press **Create sandbox**. Read the form, then close it without submitting 📷 | Fields "Organization name", "Trial length (days)" (default 14) and a ticked box "Include the standard business modules" |
| I5  | If a sandbox exists, open its "Actions for …" menu 📷. **Click no action**   | Reset, Seed org chart, Extend trial, Edit branding, Copy login link, End trial, Delete                                  |
| I6  | If a sandbox exists, open its detail panel 📷                                | A "Login link" of the form `http://localhost:3001/login?org=<code>`                                                     |
| I7  | Open that login link in a private window 📷                                  | The sign-in page shows the sandbox's organisation name (and logo, if set)                                               |

### J. Zitadel console (account: the console admin from me; look, change nothing)

| ID  | Do                                                                    | Expected                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| J1  | Open http://localhost:8080/ui/console and sign in 📷                  | The console opens                                                                                                                                                                                                     |
| J2  | Open **Users**, then the user `demo.operator` (or `owUser`) 📷        | A user page with a way to change the password. Record where the password edit control is and what it is called (expected: on the **Password and Security** tab, an edit icon on the PASSWORD card). **Do not use it** |
| J3  | Find the organisation switcher near the top and record where it is 📷 | An organisation switcher exists. Record its position and label                                                                                                                                                        |

## Finish

Close any dialog you left open, sign out of every account, and write the results as described under "Output". End with a
single line: `DONE: <PASS> pass, <DIFFERS> differs, <FAIL> fail, <BLOCKED> blocked, <SKIPPED> skipped`.

=== PROMPT END ===

## After the run

- Send the "Differences" section to whoever maintains the guides: each DIFFERS names a sentence to correct.
- Delete the `QA-` records if the stack is not throwaway.
- To test sandbox creation itself, do it by hand once: the prompt stops short of "Create sandbox" on purpose.
