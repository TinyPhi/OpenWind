## [Unreleased — tender no longer has two fields that nothing filled in (#1455, #1515)]

### Changed

- **The tender module no longer has "Submitted At" and "Submitted By" fields.** The module said the workflow engine wrote them when a tender was submitted, but nothing did, so the list column and the two detail fields stayed empty. When a tender was submitted, and by whom, is in its transition history, which the server writes and a client cannot change. The tender list has no "Submitted At" column any more.
- A new test shows a client cannot set the submit time or name another user in a transition request, and the history keeps the real user and the server's time.

### Not in this change

- Tenants that installed the module before this change keep the two empty fields; nothing removes them (#673). Any value in them was typed in by a client, since nothing wrote them.
- The history is swept after the tenant's evidence window (default 2555 days), so a submit time is not available after that.
- Showing "submitted" and "started" times on a record's page is separate work.
