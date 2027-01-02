-- docker-compose.managed.yml only. 001_setup.sql creates the roles with passwords that are published in this
-- repository; this replaces them with the ones from the environment, before anything can connect.
-- Postgres runs it once, when it creates the database. To change a password later, see docs/choose-your-services.md.

-- Keep the passwords out of the server log and out of pg_stat_statements.
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
SET log_min_duration_statement = -1;
SET pg_stat_statements.track_utility = off;

\getenv superuser_password POSTGRES_PASSWORD
\getenv app_user_password APP_USER_PASSWORD
\getenv migration_user_password MIGRATION_USER_PASSWORD

-- All or nothing, so an interrupted run cannot leave some of the published passwords in place.
BEGIN;
ALTER ROLE platform PASSWORD :'superuser_password';
ALTER ROLE app_user PASSWORD :'app_user_password';
ALTER ROLE migration_user PASSWORD :'migration_user_password';

-- Only Superset signs in as these, and this setup has no Superset.
ALTER ROLE analytics_user NOLOGIN PASSWORD NULL;
ALTER ROLE superset_user NOLOGIN PASSWORD NULL;
COMMIT;
