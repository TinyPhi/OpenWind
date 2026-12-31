#!/bin/sh
# Write runtime config into the built SPA so window.__CONFIG__ is populated.
# This runs every time the container starts — no rebuild needed to change config.
# JSON.stringify, so a quote in a value cannot break the page.
set -e
node -e '
const env = (name) => process.env[name] || "";
const config = {
  ZITADEL_ISSUER: env("ZITADEL_URL") || env("ZITADEL_ISSUER"),
  ZITADEL_OIDC_CLIENT_ID: env("ZITADEL_OIDC_CLIENT_ID"),
  API_URL: env("APP_URL") + "/api",
  IDLE_LOGOUT_ENABLED: env("VITE_IDLE_LOGOUT_ENABLED"),
  IDLE_LOGOUT_TIMEOUT_MINUTES: env("VITE_IDLE_LOGOUT_TIMEOUT_MINUTES"),
};
require("fs").writeFileSync(
  "/app/dist/env.js",
  "window.__CONFIG__ = " + JSON.stringify(config, null, 2) + ";\n",
);
'

exec serve -s /app/dist -l 3000
