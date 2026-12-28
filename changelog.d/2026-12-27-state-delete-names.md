## [Unreleased — deleting a workflow step names the steps still in use (#1694)]

### Fixed

- **A refused step delete now says which steps still hold work items, and how many.** An item that is
  being moved or created into a step can also no longer end up in a step deleted at the same moment.
