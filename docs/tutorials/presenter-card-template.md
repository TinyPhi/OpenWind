# Presenter card (template)

Copy this file, fill every `<…>` in, print it, and keep the **filled copy outside the repository**: it holds
passwords. The guide to follow is [Present a demo](presenting-a-demo.md).

Fill it in from the pack's own demo script and from the output of `pnpm demo:apply`. One card per pack.

---

## Presenter card: `<pack name>`

Prepared by `<name>` on `<date>` for `<presenter>`. Questions or trouble: `<name, phone>`.

### Where and how

| Item                 | Value                                                            |
| -------------------- | ---------------------------------------------------------------- |
| Folder on the laptop | `<path to the OpenWind folder>`                                  |
| App address          | `<http://…>`                                                     |
| Pack id              | `<pack-id>`                                                      |
| Tenant id            | `<uuid>`                                                         |
| Reset command        | `pnpm demo:apply <pack-id> --tenant <uuid> --wipe --grant-roles` |
| Check command        | `pnpm demo:verify <pack-id> --tenant <uuid>`                     |
| Reset takes about    | `<minutes>`                                                      |
| Reset at             | `<30 minutes before, or the pack's own time and why>`            |
| Network needed       | `<same Wi-Fi as the phone / none>`                               |

### Who is who

One row per persona. Use a separate browser profile for each.

| Person (role in the story) | Sign in as | Password | Their screen shows | Used in moment |
| -------------------------- | ---------- | -------- | ------------------ | -------------- |
| `<role: what they do>`     | `<login>`  | `<…>`    | `<first page>`     | `<1, 3>`       |

### The path

Total `<minutes>`. Each moment: who is on screen, what you do, what to say, what the audience should take away.

| #   | Minutes | Who      | Screen / action     | Say                                      | Takeaway      |
| --- | ------- | -------- | ------------------- | ---------------------------------------- | ------------- |
| 1   | `<5>`   | `<role>` | `<open X, click Y>` | `<one sentence in the audience's words>` | `<one thing>` |
| 2   |         |          |                     |                                          |               |

**Optional, skip if short of time:** `<moments>`
**If the audience asks about `<topic>`:** `<one-sentence answer, or "we will follow up">`

### Do not show

- `<screens, records or features that are not ready or not part of this pack>`

### If X then Y (specific to this path)

| If                                  | Then                   |
| ----------------------------------- | ---------------------- |
| `<the step most likely to stumble>` | `<what to do instead>` |

### Backup

`<where the recorded or slide version is, and how to open it>`
