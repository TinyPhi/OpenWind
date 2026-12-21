# Tutorials

Step-by-step guides for people, not reference for the code. Each one says who it is for and what you will have at the
end.

## Pick your guide

**Using or administering OpenWind**

| Guide                                                 | For                                    | You end with                                                                       |
| ----------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------- |
| [Using OpenWind](using-openwind.md)                   | People who raise and handle requests   | You can sign in, raise a request, work it through its steps and find what you need |
| [OpenWind for administrators](openwind-for-admins.md) | The person who sets an organisation up | People with the right roles, a workflow that fits, automations and on-call cover   |

**Building OpenWind**

| Guide                                                     | For                             | You end with                                                                                    |
| --------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Developer getting started](developer-getting-started.md) | An engineer new to the codebase | The stack running, the repository map, the daily commands and the path to a merged pull request |
| [Your first change](developer-first-change.md)            | The same engineer, next         | One small change made the repository's way, with a test and the checks green                    |

**Showing OpenWind**

| Guide                                                 | For                                         | You end with                                                                           |
| ----------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Prepare a demo machine](demo-machine-setup.md)       | Whoever sets a laptop up (technical)        | A laptop that runs OpenWind with a populated demo sandbox and a card for the presenter |
| [Accounts and sign-ins](accounts-and-sign-ins.md)     | Anyone with several logins to keep straight | Which account is which, where each signs in, and how to recover a lost password        |
| [Present a demo](presenting-a-demo.md)                | Whoever shows the demo (any background)     | Confidence to sign in, walk the path, reset between runs and recover from a snag       |
| [Presenter card template](presenter-card-template.md) | The person preparing a presenter            | A one-page card the presenter keeps next to the laptop                                 |

## How the pieces fit

```
setup.sh ──► the app runs (sign-in, API, UI)
   │
demo:instance-standup ──► a platform-admin operator + the keys sandbox creation needs
   │
platform-admin dashboard ──► a sandbox (an empty organisation for the demo)
   │
demo:apply <pack> ──► the pack's workflows, teams, people and records go into the sandbox
   │
demo:verify <pack> ──► replays the demo path and tells you it still works
```

The first three steps are done once per machine. `demo:apply --wipe` and `demo:verify` are what a presenter runs
before each meeting.

## Where the detail lives

- Stack set-up and every flag: [local-setup](../local-setup.md), sections "A demo instance on a laptop" and "Demo
  packs".
- What a pack is and the rules it follows: [demo-packs](../specs/demo-packs.md).
- Status and the full run order: [demo-packs-tasks](../specs/demo-packs-tasks.md#documents-and-run-order).

Packs themselves (the data, personas and demo script for one business) are sales material and are **not** in this
repository. Keep them in a private repository and clone it into `demo-packs/` (git-ignored).
