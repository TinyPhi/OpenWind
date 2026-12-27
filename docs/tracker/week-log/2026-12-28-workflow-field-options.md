# 2026-12-28 — options on the workflow page's add-detail form

- The workflow page's form sent no `config`, so a choice field created there had no options. It now uses the entity-type page's options editor, moved to `components/enum-options-list.tsx`.
- Checked in the browser on the local stack; a page test covers the request body.
