## [Unreleased — a fresh setup starts again (#1482)]

### Fixed

- **A fresh `./setup.sh` no longer ends with a backend that will not start.** `.env.example` ships `NOTIFY_BASE_URL=` empty, and the config read the empty string as a bad URL, so `ow-backend` restarted in a loop. An empty `NOTIFY_BASE_URL` now means "not set". A value that is not an `https://` URL is still refused, and switching WhatsApp alerts on still needs the URL.
