# Present a demo

**For:** the person showing OpenWind to a prospect, whether or not they are technical.
**You need:** a prepared laptop and a filled-in [presenter card](presenter-card-template.md) from whoever set it up
([Prepare a demo machine](demo-machine-setup.md)).
**You end with:** a clean start, a walk through the path on your card, and a plan for what to do when something goes
wrong.

You are not expected to know how OpenWind works inside. You are expected to know **your path**, to start from a
clean state, and to know the three things to do when something looks wrong.

## The idea in one minute

The demo runs on **sample data** for an invented business. There are several **people** (personas): for example a
manager, a coordinator, a field worker. Each signs in separately and sees their own screen. The demo shows one piece of
work moving between those people, which is the point of OpenWind: work flows between roles, nothing is lost on the way,
and the manager sees the whole picture.

Nothing you do in the demo affects a real business. You can always put it back (see "Reset").

## What to have handy

- The laptop, charged, **plugged in** during the meeting, with sleep turned off (System Settings, Battery or Lock
  Screen).
- Your **presenter card**: addresses, each person's login, the reset command, your path.
- A **second device** (your phone) if your path has a phone step, signed in already.
- A way to show **two people at once**: one browser window per person, each in its own **profile** (Chrome: the
  profile icon, Add) or a private window. Signing in as a second person in the same window signs the first out.
- Zoom the browser to 110–125 % so the back of the room can read it.
- Close mail, chat and anything with notifications. Turn on Do Not Disturb.

## 24 hours before

1. Open the laptop, connect to the same network you will use in the meeting.
2. Run the **reset** (below).
3. Run through your whole path once, alone, with the card in your hand.
4. Note anything that surprised you and tell whoever prepared the machine now, not on the day.

## 30 minutes before

1. Plug in. Check the address on your card opens and shows the sign-in page.
2. Run the **reset** again, **unless your card gives a different time** (some demos have things that appear a few
   minutes after a reset, and the card then tells you to reset closer to the start). It takes a few minutes; if you
   reset now, you have time to recover.
3. Sign in each person in their own browser profile and leave them open, each on the first screen of their part.
4. Check the phone if you use one.

## 10 minutes before

- Do **not** change anything, except what your card says to do at this point (the reset, if the card puts it here).
  Otherwise no resets now: a reset in the last ten minutes leaves no time to recover.
- Look at the first screen your audience will see. Is it the right person, the right page?
- Water, notes, card.

## Reset: how to start clean

You do this before every meeting. It puts the sample business back exactly as it was and then checks that it works.

1. Open the **Terminal** app.
2. Go to the OpenWind folder, as written on your card (the first line).
3. Paste the **reset command** from your card. It looks like this, with your own values filled in:

   ```bash
   pnpm demo:apply <pack> --tenant <tenant-id> --wipe --grant-roles
   ```

4. Wait until it finishes and shows the list of people and their logins. A few minutes is normal.
5. Paste the **check command** from your card:

   ```bash
   pnpm demo:verify <pack> --tenant <tenant-id>
   ```

6. It must say that every step passed. If it does, you are ready.

If the reset or the check shows an error, **do not improvise**. Take a photo of the screen, send it to the person named
on your card, and use "If something goes wrong" below.

One message to know by sight: if the reset finishes with a line like **"6 of 6 role grants did not happen"**, the sample
data is loaded but the people who need to approve or assign things cannot yet do their part, so the demo would stall in
the middle. Treat it as an error: photo, send it to the person on your card, and do not present until it is fixed.

A reset replaces the sample records with their original versions. Anything you typed in during practice is gone,
which is what you want. It does not touch the people's passwords.

## During the meeting

- **Say what you are about to do before you do it**: "Now the coordinator will assign this to a field worker." The
  audience needs to know whose screen they are looking at.
- **Change person on purpose.** Pause, switch window, say who it is now.
- **Stay on your path.** The sample data is built for it. Wandering into other corners is where unexpected things live.
- **Pause for questions at the end of each moment**, not in the middle of one.
- **Time:** your card says how long each part takes. If you are behind, skip the optional parts listed on the card, not
  the last moment.

## If something goes wrong

Say it plainly and calmly: "Let me show you that another way." Audiences forgive a hiccup that is handled well.

| What you see                            | What to do                                                                                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A page is blank or keeps loading        | Refresh once. Then check the address on your card is the one in the browser.                                                                                                                              |
| You are asked to sign in again          | Sign in with the person's login from your card. Passwords are case-sensitive.                                                                                                                             |
| You signed in as the wrong person       | Sign out and in again in the right profile. Do not continue as the wrong person.                                                                                                                          |
| A record you expect is not there        | You are probably on the wrong person's screen. Check who you are (top right).                                                                                                                             |
| The phone does not show the update      | Pull to refresh. If still nothing, carry on from the laptop and mention the phone as "the same thing, on a phone".                                                                                        |
| The laptop was asleep and nothing works | Wait 30 seconds for it to reconnect, refresh. If not, go to the next row.                                                                                                                                 |
| Nothing works                           | Say you will show the recorded or slide version (your card says where it is) and send a message to the person named on the card after the meeting. Do not try to fix the system in front of the audience. |

## What not to show

- The Terminal (the reset is done before the meeting).
- The platform-admin pages (the sandbox list and its logins).
- Anything on your card marked **Do not show**.
- The credentials file: it holds logins for every person.

## After the meeting

1. Do not reset. Leave the data as it ended; it may help you remember questions.
2. Write down what the audience asked and where they hesitated: it improves the demo more than anything else.
3. Send those notes to the person on your card.
4. Reset before the next meeting.
