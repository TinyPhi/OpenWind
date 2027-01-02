## [Unreleased — event subscription approval cannot be bypassed (#1817)]

### Security

- **A changed event subscription needs a new approval, with no way round it.** When a service changed its URL, disabling and then enabling the subscription made the new URL live without approval. The old approval is now cleared.
- **Adding an event type with personal data always needs approval.** A subscription approved for `work_item.created` could add `work_item.assigned`, which sends the assignee's email, without one.
- **Changes made at the same moment are no longer approved or overwritten.** This includes a service update that could undo an admin's disable.

### Changed

- **`POST /event-subscriptions/:id/approve` now requires `expectedUpdatedAt`**, the `updatedAt` the admin saw. It returns 409 `SUBSCRIPTION_APPROVAL_STALE` if the subscription has changed since.
