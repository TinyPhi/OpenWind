"""Superset configuration — OpenWind reporting (track 3G, Stage 1).

Loaded via SUPERSET_CONFIG_PATH. Everything security-relevant here is driven by
environment variables that @platform/config validates before the API will start
in production — see packages/config/src/env.ts.

Spec: docs/specs/superset-embedded-dashboarding.md
"""

import ast
import hashlib
import hmac
import logging
import json
import os
import re
import traceback
from datetime import timedelta

logger = logging.getLogger(__name__)

# ─── Secrets ────────────────────────────────────────────────────────────────
# No fallback values. A missing key here should stop the container, not quietly
# start Superset on a guessable signing key — a known SECRET_KEY forges an admin
# session, which is the mechanism behind CVE-2023-27524 (that CVE itself does
# not affect 4.0.2; shipping a default key recreates the same attack anyway).
#
# A missing key raises KeyError as before. An empty one is refused too: with
# secrets delivered by the OpenBao startup loader (ADR-023), compose passes
# `${VAR:-}`, so a value missing from OpenBao must not arrive as "" and become
# a signing key. In production (NODE_ENV=production, set by
# docker-compose.prod.yml) the development defaults committed in .env and
# anything shorter than 32 characters are refused, matching the API's guards in
# packages/config/src/env.ts and the migration runner.
_PRODUCTION = os.environ.get("NODE_ENV") == "production"
_DEV_SECRET_DEFAULTS = {
    "SUPERSET_SECRET_KEY": "superset_dev_secret_key_change_in_prod",
    "SUPERSET_GUEST_TOKEN_SECRET": "superset_guest_dev_secret_key",
    "REPORTING_BINDING_SECRET": "reporting_binding_dev_secret_change_me_0001",
}


def _secret(name: str) -> str:
    value = os.environ[name]
    if not value.strip():
        raise RuntimeError(f"{name} is empty; refusing to start Superset without it")
    if _PRODUCTION:
        if value == _DEV_SECRET_DEFAULTS.get(name):
            raise RuntimeError(
                f"{name} is its development default; refusing to start in production"
            )
        if len(value) < 32:
            raise RuntimeError(
                f"{name} must be at least 32 characters in production"
            )
    return value


SECRET_KEY = _secret("SUPERSET_SECRET_KEY")
GUEST_TOKEN_JWT_SECRET = _secret("SUPERSET_GUEST_TOKEN_SECRET")
# Signs each reporting connection's tenant binding (see DB_CONNECTION_MUTATOR).
# The database holds the same secret (migration 0128, synced by the migration
# runner) and verifies the signature against the connection's *current*
# settings, so a session that changes its tenant, scope or user after connect
# sees no rows. No fallback: without it every reporting query returns nothing.
REPORTING_BINDING_SECRET = _secret("REPORTING_BINDING_SECRET")

# Passwords superset-init uses to provision accounts. Only superset-init gets
# them, so they're checked when present: in production a committed dev default
# is refused here, since the API no longer holds these values (ADR-023).
_DEV_PASSWORD_DEFAULTS = {
    "SUPERSET_ADMIN_PASSWORD": "admin_dev_password",
    "SUPERSET_SERVICE_ACCOUNT_PASSWORD": "service_account_dev_password",
}
if _PRODUCTION:
    for _name, _dev_value in _DEV_PASSWORD_DEFAULTS.items():
        if os.environ.get(_name) == _dev_value:
            raise RuntimeError(
                f"{_name} is its development default; refusing to start in production"
            )

SQLALCHEMY_DATABASE_URI = os.environ["DATABASE_URL"]

# ─── Embedding ──────────────────────────────────────────────────────────────
# Header text and browser tab title. Left unset, Superset defaults to
# "Superset" everywhere - this is the standalone-login surface (Stage 2),
# so it should read as the OpenWind product, not the tool underneath it.
APP_NAME = "OpenWind"


def _logo_right_text() -> str:
    # LOGO_RIGHT_TEXT is called with no arguments (superset/views/base.py's
    # menu_data: `brand_text()`), so the current user comes from
    # flask_login's request-scoped current_user, not a passed parameter.
    # Real, per-request data - the same first/last name Zitadel supplied at
    # login (auth_user_oauth below), not a placeholder.
    from flask_login import current_user

    if current_user and current_user.is_authenticated:
        # Not the username: it is the opaque Zitadel subject (#1303).
        name = " ".join(
            part
            for part in (
                getattr(current_user, "first_name", "") or "",
                getattr(current_user, "last_name", "") or "",
            )
            if part
        )
        return f"User: {name or current_user.username}"
    return ""


LOGO_RIGHT_TEXT = _logo_right_text

FEATURE_FLAGS = {
    "EMBEDDED_SUPERSET": True,
    # docs/specs/superset-standalone-with-zitadel.md T18/T19 — without this,
    # Dashboard.roles (what bootstrap.py's dashboard-grant loop actually
    # sets) is silently ignored for any normally-logged-in FAB role; it only
    # matters for the embedded guest-token path, which uses a completely
    # different mechanism (the guest role + embedded dashboard uuid lookup).
    # Confirmed live: a "user"-role standalone login still saw "My
    # Organisation Overview" despite lacking the ReportingStaff role that
    # dashboard is gated on, until this flag was turned on — the fix wasn't
    # inert by design, it was inert because Superset itself defaults this
    # flag to False (superset/config.py:708) and nothing here ever set it.
    "DASHBOARD_RBAC": True,
}

# The role guests are given when they present a pass.
#
# NOT "Public". Public is Flask-AppBuilder's *anonymous* role (AUTH_ROLE_PUBLIC
# defaults to "Public"), so granting embedded-viewer permissions to it hands
# them to every unauthenticated visitor, not just pass holders. Verified on a
# running instance before this was written: with permissions on Public, an
# unauthenticated GET /api/v1/dashboard/ answered 200 rather than 401.
#
# bootstrap.py creates this role and grants it exactly the permissions an
# embedded dashboard needs (EMBEDDED_VIEWER_PERMISSIONS). Spec R6 / §V.
GUEST_ROLE_NAME = "EmbeddedViewer"

# How long a pass is valid. Superset's own default is 300s
# (superset/config.py). The spec's revocation guarantee (R9) is stated as 60s —
# a pass cannot be revoked mid-life, so this value *is* the window during which
# a disabled user or tenant keeps working. Left unset, the real window would be
# five times what the spec promises.
GUEST_TOKEN_JWT_EXP_SECONDS = 60

# Audience is deliberately not set: Superset falls back to get_url_host(), which
# binds each pass to the instance that issued it. That default is what prevents
# a pass minted against staging from being replayed against production, so
# setting it by hand here would only risk weakening it.

# ─── Tenant isolation ───────────────────────────────────────────────────────
# This is the whole tenancy boundary for reporting. Read it before changing it.
#
# The platform's own isolation is Postgres row-level security, keyed on a
# per-connection setting: every policy is
# `tenant_id = current_setting('app.tenant_id', true)::uuid`, and the API sets
# that setting per request. Superset does not do that, which is what made
# reporting isolation an open question — a shared reporting connection with no
# setting would see either nothing or everything, depending on the role.
#
# DB_CONNECTION_MUTATOR closes it. Superset calls this hook while building the
# connection for a query, and hands it the identity of whoever asked. We stamp
# that identity onto the connection as `app.tenant_id`, so the platform's
# EXISTING RLS policies apply to Superset exactly as they apply to the API. No
# new views, no second isolation mechanism to keep in sync with the first.
#
# Two properties make this safe, both verified against this image's source
# rather than assumed:
#
#  1. No connection is reused across tenants. `get_sqla_engine()`
#     takes `nullpool: bool = True` by default, so NullPool is used: a fresh
#     physical connection per query, closed after. A stamped connection cannot
#     be handed to a different tenant's request later.
#  2. The identity is available without enabling impersonation.
#     `get_effective_user()` consults `get_username()` — i.e. `g.user.username`,
#     which for an embedded request is the `user.username` field of the guest
#     token our mint endpoint issues — before it ever looks at
#     `impersonate_user`.
#
# Property 1 is a behaviour of the Superset image, not a setting here, so a
# version bump could change it without anyone touching this file. The assertion
# below checks it against the installed Superset source and stops startup if it
# no longer holds. Once the CI job that runs it against the built image lands,
# that together turns "NullPool is the default" from a comment into a gate (#729).
# Only the public surface is checked. `get_sqla_engine()` passes `nullpool`
# explicitly into Superset's private `_get_sqla_engine()`, so the private
# method's own default cannot change what a caller of the public API gets, and
# Superset gives no stability promise for private names. A rename there must not
# stop Superset starting. (A default of `nullpool: bool = False` anywhere in
# models/core.py would still be refused, by the opt-out scan below.)
_POOLED_ENTRYPOINTS = ("get_sqla_engine", "get_raw_connection")


def _nullpool_default_is_true(func):
    """True when `func` has a `nullpool` parameter whose default is the constant True."""
    a = func.args
    positional = a.posonlyargs + a.args
    defaults = [None] * (len(positional) - len(a.defaults)) + list(a.defaults)
    for arg, default in list(zip(positional, defaults)) + list(zip(a.kwonlyargs, a.kw_defaults)):
        if arg.arg == "nullpool":
            return isinstance(default, ast.Constant) and default.value is True
    return False


def _sets_poolclass_to_nullpool(tree):
    """True when some `if nullpool:` block assigns `...["poolclass"] = NullPool`.

    Read from the parsed syntax tree, so the one-liner form, comments between the
    `if` and its body, and any formatting all count the same. The class may be written bare
    (`NullPool`) or qualified (`pool.NullPool`, `sqlalchemy.pool.NullPool`), so a change of
    import style in a later Superset release does not stop startup.
    """
    for node in ast.walk(tree):
        if not (isinstance(node, ast.If) and isinstance(node.test, ast.Name) and node.test.id == "nullpool"):
            continue
        for stmt in node.body:
            for sub in ast.walk(stmt):
                if (
                    isinstance(sub, ast.Assign)
                    and (
                        (isinstance(sub.value, ast.Name) and sub.value.id == "NullPool")
                        or (isinstance(sub.value, ast.Attribute) and sub.value.attr == "NullPool")
                    )
                    and any(
                        isinstance(t, ast.Subscript)
                        and isinstance(t.slice, ast.Constant)
                        and t.slice.value == "poolclass"
                        for t in sub.targets
                    )
                ):
                    return True
    return False


def assert_connections_not_pooled(superset_dir: "str | os.PathLike | None" = None) -> None:
    """Refuse to start if reporting connections could be reused across tenants.

    `Database.get_sqla_engine()` and `get_raw_connection()` must default to
    `nullpool=True`, an `if nullpool:` block must set `poolclass = NullPool`, and
    nothing in Superset may opt out with `nullpool=False` passed by keyword. Any
    of those failing means a connection stamped with one tenant's `app.tenant_id`
    can be handed to another tenant's query.

    The first two checks read the parsed syntax tree of `models/core.py`. The
    opt-out check is a source-text scan for the keyword form, not a syntax-tree
    walk: a positional or indirectly-computed opt-out would not be caught, and,
    being a substring match, it can also conservatively fail startup on a mere
    comment or docstring that mentions `nullpool=False`.

    Reads source text only and imports nothing from Superset, so it is safe to
    run while Superset is still loading this config. A source tree it cannot
    find, read or parse is a failure too: an unverifiable guarantee is not a
    guarantee.

    Startup cost: the opt-out scan reads every `.py` file under the Superset
    package, about 0.2 to 0.6 s on Superset 6.1.0 (1,176 files, measured on a developer
    machine, warm cache), once per process start.
    """
    import importlib.util
    from pathlib import Path

    if superset_dir is None:
        spec = importlib.util.find_spec("superset")
        locations = list(getattr(spec, "submodule_search_locations", None) or [])
        if not locations:
            raise RuntimeError(
                "NullPool guard: the superset package was not found, so the "
                "connection-pooling guarantee cannot be verified"
            )
        superset_dir = locations[0]
    root = Path(superset_dir)

    core_path = root / "models" / "core.py"
    try:
        core = core_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise RuntimeError(
            f"NullPool guard: cannot read {core_path} to verify pooling ({exc})"
        ) from exc
    try:
        tree = ast.parse(core)
    except SyntaxError as exc:
        raise RuntimeError(
            f"NullPool guard: cannot parse {core_path} to verify pooling ({exc})"
        ) from exc

    problems = []
    for name in _POOLED_ENTRYPOINTS:
        defs = [
            n
            for n in ast.walk(tree)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name
        ]
        if not defs or not all(_nullpool_default_is_true(d) for d in defs):
            problems.append(f"{name}() no longer defaults to nullpool=True")
    if not _sets_poolclass_to_nullpool(tree):
        problems.append("`if nullpool:` no longer sets poolclass = NullPool")

    opt_out = re.compile(r"nullpool\s*(?::\s*bool\s*)?=\s*False\b")
    for path in root.rglob("*.py"):
        rel = path.relative_to(root)
        if "tests" in rel.parts:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise RuntimeError(
                f"NullPool guard: cannot read {rel} to verify it has no "
                f"nullpool=False opt-out ({exc})"
            ) from exc
        if opt_out.search(text):
            problems.append(f"{rel} opts out with nullpool=False")

    if problems:
        raise RuntimeError(
            "NullPool guard: Superset may reuse database connections across "
            "tenants, which would let one tenant's app.tenant_id reach another "
            "tenant's query. Re-verify tenant isolation before changing this "
            "check (ADR-019, #729): " + "; ".join(problems)
        )


assert_connections_not_pooled()

# Fails closed. If the identity is absent or not a tenant id (an admin browsing
# Superset directly, say), the setting is left unset. `current_setting(...,
# true)` then returns NULL, every RLS policy evaluates false, and the query
# returns no rows. The failure mode is an empty dashboard, never another
# tenant's data.
# Subject ids reach a connection string, so only characters that cannot
# terminate an option or start another are permitted. Zitadel issues numeric
# subjects; the wider set matches what the API already accepts as a principal.
# ─── Which Superset events are audited ──────────────────────────────────────
# Superset names each logged event after the REST handler that served it, and
# logs the request's own fields (path, sql, client_id, result_format) in the
# record. The names below are Superset 6.1.0's, read off the events it actually
# writes. They are not the older sql_json / csv names an earlier version of this
# file mapped, which 6.1.0 never emits — so SQL Lab queries and exports left no
# platform audit row at all (#709). A Superset upgrade that renames them fails
# test_audit_mapping.py, which pins these against real recorded events.
#
# Chart queries (`execute_sql`, `ChartDataRestApi.data` as JSON) are NOT audited:
# a dashboard fires many per view and they are not user-written SQL. Only the
# two things the spec names are: a query typed into SQL Lab, and an export.
# ─── Who an audit row is about ──────────────────────────────────────────────
# The standalone spec (T11) keys the audit trail to the Zitadel subject, not to
# a login name: a login name is mutable and not unique across tenants, and the
# platform's other audit rows already use the subject as actor. Every login
# carries `owsub:<subject>` (staff included, unlike `owuser:`, which also
# narrows what a session may see and so exists for non-staff only). `owsub:`
# grants no permission and is never read by the isolation code.
SUBJECT_ROLE_PREFIX = "owsub:"
_OWN_ROWS_PREFIX = "owuser:"


def audit_actor(user):
    """The identifier an audit row records for `user`: never the login name.

    Order: the `owsub:` subject, then the `owuser:` subject (a user who has not
    logged in since `owsub:` was introduced), then Superset's own numeric user
    id. More than one subject of a kind is a broken account, so that kind is
    skipped rather than guessed between.
    """
    names = [getattr(r, "name", "") or "" for r in (getattr(user, "roles", None) or [])]
    for prefix in (SUBJECT_ROLE_PREFIX, _OWN_ROWS_PREFIX):
        found = [n[len(prefix):] for n in names if n.startswith(prefix)]
        if len(found) == 1 and _PRINCIPAL_ID_RE.match(found[0]):
            return found[0]
    uid = getattr(user, "id", None)
    return f"superset-user:{uid}" if uid is not None else "unknown"


_SQLLAB_EXECUTE_PATH = "/api/v1/sqllab/execute"
_EXPORT_FORMATS = ("csv", "xlsx")


def classify_audit_event(action, record):
    """The reporting audit action for one Superset event, or None to skip it."""
    path = str((record or {}).get("path") or "").rstrip("/")
    # Superset labels the execute handler `get_results`; the path tells it apart
    # from the real results fetch (/api/v1/sqllab/results/).
    if action == "SqlLabRestApi.get_results" and path == _SQLLAB_EXECUTE_PATH:
        return "reporting.query_executed"
    # Streaming and plain SQL Lab exports are two handlers for the same act. The
    # plain one is refused for Stage 2 roles today (can_export_csv is withheld,
    # ADR-019 OQ-1), but is audited all the same: a role change must not open an
    # export route that leaves no record.
    if action in ("SqlLabRestApi.export_streaming_csv", "SqlLabRestApi.export_csv"):
        return "reporting.exported"
    if action == "ChartDataRestApi.data":
        # POST /chart/data carries result_format in the body; GET
        # /chart/<id>/data/ carries it as ?format=.
        fmt = (record or {}).get("result_format") or (record or {}).get("format")
        if str(fmt or "").lower() in _EXPORT_FORMATS:
            return "reporting.exported"
    return None


# ─── SQL literal redaction for reporting audit trail (#1139, ADR-019 criterion 11) ────
# String and numeric literals and comment bodies are stripped from SQL text before a
# reporting.* audit row is written, so personal data typed into SQL Lab queries is
# never stored in the audit trail. Quoted identifiers, keywords, table and column
# names, and statement structure remain intact. The scanner fails closed: anything it
# cannot see the end of (a string, dollar-quote, quoted identifier or block comment)
# is redacted to the end of the statement. Strings follow Postgres'
# standard_conforming_strings = on (the default): a backslash escapes a quote only
# inside E'...'.
_DIGITS = r"\d+(?:_\d+)*"
# Postgres identifier and dollar-quote tag characters include every character >= U+0080.
_NON_ASCII = "\u0080-\U0010ffff"
_DOLLAR_TAG = rf"\$(?:[A-Za-z_{_NON_ASCII}][A-Za-z0-9_{_NON_ASCII}]*)?\$"
# A dollar-quote may open right after a digit (`1$a$ ...` is the number 1, then a quote), so
# digits are not excluded here; an identifier such as `t1$x$` is over-redacted, which is safe.
_NOT_AFTER_IDENT = rf"(?<![A-Za-z_${_NON_ASCII}])"
_SQL_TOKEN_RE = re.compile(
    rf"""
      (?P<BLOCK_COMMENT>/\*)
    | (?P<LINE_COMMENT>--[^\r\n]*)
    | (?P<QUOTED_IDENT>"(?:""|[^"])*")
    | (?P<DOLLAR_STRING>{_NOT_AFTER_IDENT}(?P<TAG>{_DOLLAR_TAG})[\s\S]*?(?P=TAG))
    | (?P<ESCAPE_STRING>(?<![A-Za-z0-9_${_NON_ASCII}])[eE]'(?:\\[\s\S]|''|[^'\\])*')
    | (?P<STRING_LITERAL>'(?:''|[^'])*')
    | (?P<NUMERIC_LITERAL>(?<![\w$])(?:0[xXoObB](?:_?[0-9a-fA-F])+|(?:{_DIGITS}(?:\.(?:{_DIGITS})?)?|\.{_DIGITS})(?:[eE][+-]?{_DIGITS})?)\w*)
    | (?P<UNTERMINATED>(?<![A-Za-z0-9_${_NON_ASCII}])[eE]'[\s\S]*|{_NOT_AFTER_IDENT}{_DOLLAR_TAG}[\s\S]*|'[\s\S]*|"[\s\S]*)
    | (?P<OTHER>[\s\S])
    """,
    re.VERBOSE,
)
# Postgres continues a string across a newline: `E'a'<newline>'b'` is one escape string, and the
# second piece keeps backslash-escape mode. Only whitespace and `--` comments may sit between.
_ESCAPE_CONTINUATION_RE = re.compile(r"[ \t\f\r]*(?:--[^\n]*)?\n(?:[ \t\f\r\n]|--[^\n]*)*(?=')")
_ESCAPE_BODY_RE = re.compile(r"'(?:\\[\s\S]|''|[^'\\])*'")


def _block_comment_end(sql: str, start: int) -> int:
    """Index just past the block comment that opens at `start`; len(sql) if it never closes.

    Postgres nests block comments, so `/* a /* b */ c */` is one comment.
    """
    depth = 0
    i = start
    n = len(sql)
    while i < n:
        if sql.startswith("/*", i):
            depth += 1
            i += 2
        elif sql.startswith("*/", i):
            depth -= 1
            i += 2
            if depth == 0:
                return i
        else:
            i += 1
    return n


def redact_sql_literals(sql: str) -> str:
    """Redacts literals and comment bodies from SQL text, preserving structure and identifiers."""
    if not sql:
        return ""
    pieces = []
    pos = 0
    n = len(sql)
    while pos < n:
        m = _SQL_TOKEN_RE.match(sql, pos)
        kind = m.lastgroup
        if kind == "BLOCK_COMMENT":
            pos = _block_comment_end(sql, pos)
            pieces.append("/* [REDACTED] */")
            continue
        pos = m.end()
        if kind == "ESCAPE_STRING":
            while cont := _ESCAPE_CONTINUATION_RE.match(sql, pos):
                body = _ESCAPE_BODY_RE.match(sql, cont.end())
                pos = body.end() if body else n
                if not body:
                    break
        if kind in ("STRING_LITERAL", "ESCAPE_STRING", "DOLLAR_STRING", "UNTERMINATED"):
            if kind == "UNTERMINATED" and m.group(0)[0] == '"':
                pieces.append('"[REDACTED]"')
            else:
                pieces.append("'[REDACTED]'")
        elif kind == "LINE_COMMENT":
            pieces.append("-- [REDACTED]")
        elif kind == "NUMERIC_LITERAL":
            pieces.append("[REDACTED]")
        else:
            pieces.append(m.group(0))
    return "".join(pieces)


def compute_sql_hash(sql: str) -> str:
    """Statement fingerprint: sha256 of the redacted, whitespace-normalised SQL.

    Takes raw SQL but hashes only what redaction leaves, so statements that differ
    only in a literal or a comment share a fingerprint and the hash cannot be used
    to test guesses against the redacted values (#1139, ADR-019 criterion 11/13).
    """
    if not sql:
        return ""
    normalised = re.sub(r"\s+", " ", redact_sql_literals(sql)).strip()
    return hashlib.sha256(normalised.encode("utf-8")).hexdigest()


def posted_chart_body():
    """The chart-data request body as the browser sent it, or {} when there is none.

    Superset's own log record for the chart "Export to .CSV" form post is reduced
    to the first query's parameters: the dataset and the saved chart's id, which
    sit in the posted body, are gone from it. The body is read here instead, once
    per request and cached on `g`. A JSON post is read through Flask's own cached
    parse (`collect_request_payload` already called `get_json(cache=True)`); a form
    post carries the same document as a JSON string in `form_data`.
    """
    try:
        from flask import g, has_request_context, request

        if not has_request_context():
            return {}
        cached = g.get("_ow_chart_body")
        if cached is not None:
            return cached
        body = {}
        if request.is_json:
            parsed = request.get_json(silent=True)
            body = parsed if isinstance(parsed, dict) else {}
        elif request.form.get("form_data"):
            parsed = json.loads(request.form["form_data"])
            body = parsed if isinstance(parsed, dict) else {}
        g._ow_chart_body = body
        return body
    except Exception:  # noqa: BLE001 - never let this break the request
        return {}


def requested_result_format():
    """The export format the current request asked for, or "" when it asked for none.

    `GET /chart/<id>/data/` carries it as `?format=`; a JSON or form post carries
    `result_format` in its body. Superset's own log record cannot tell an export
    from a normal dashboard load, so the request is read here.

    Kept cheap on purpose: this runs for every chart-data event, which is the
    most frequent one on a dashboard. A query argument is read first; the body is
    parsed at most once per request (see `posted_chart_body`) and the answer is
    cached on `g`.
    """
    try:
        from flask import g, has_request_context, request

        if not has_request_context():
            return ""
        cached = g.get("_ow_export_format")
        if cached is not None:
            return cached
        fmt = request.args.get("format") or posted_chart_body().get("result_format") or ""
        g._ow_export_format = str(fmt).lower()
        return g._ow_export_format
    except Exception:  # noqa: BLE001 - never let this break the request
        return ""


_CHART_PATH_RE = re.compile(r"/chart/(\d+)/data")
_DATASOURCE_RE = re.compile(r"^\d+__[a-z_]+$")


def _export_format_label(fmt):
    """The export format for the audit row: `csv` or `xlsx`, else `unknown:<start>`.

    Allowlisted, not just truncated, so an unexpected value from a later Superset
    version is visibly unknown instead of landing as a clipped fragment.
    """
    label = str(fmt or "").lower()
    return label if label in _EXPORT_FORMATS else f"unknown:{label[:10]}"


def _as_datasource(value):
    """`8__table` from either `{"id": 8, "type": "table"}` or `"8__table"`, else None."""
    if isinstance(value, dict) and str(value.get("id", "")).isdigit() and value.get("type"):
        value = f"{int(value['id'])}__{value['type']}"
    return value if isinstance(value, str) and _DATASOURCE_RE.match(value) else None


def _as_chart_id(value):
    try:
        return int(value) if value else None
    except (TypeError, ValueError):
        return None


def chart_export_detail(record, slice_id, fmt, body=None):
    """What a chart export exported, for the audit row.

    A chart has no SQL text the request carries, so the row says which chart and
    dataset instead (spec T11: "what was exported"). `record` is Superset's log
    record, `body` the posted request body (read from the request when omitted).
    Only identifiers and the format are kept, each shape-checked, so nothing a
    caller types can reach the audit table through this.
    """
    record = record if isinstance(record, dict) else {}
    body = body if isinstance(body, dict) else posted_chart_body()
    rec_form = record.get("form_data") if isinstance(record.get("form_data"), dict) else {}
    body_form = body.get("form_data") if isinstance(body.get("form_data"), dict) else {}

    sid = None
    for candidate in (slice_id, rec_form.get("slice_id"), record.get("slice_id"),
                      body_form.get("slice_id"), body.get("slice_id")):
        sid = _as_chart_id(candidate)
        if sid:
            break
    if not sid:
        m = _CHART_PATH_RE.search(str(record.get("path") or ""))
        sid = _as_chart_id(m.group(1)) if m else None

    ds = None
    for candidate in (record.get("datasource"), body.get("datasource"),
                      rec_form.get("datasource"), body_form.get("datasource")):
        ds = _as_datasource(candidate)
        if ds:
            break

    return {
        "kind": "chart",
        "format": _export_format_label(fmt),
        "slice_id": sid,
        "datasource": ds,
    }


class _ScrubFabSecurityLogs(logging.Filter):
    """Keeps Flask-AppBuilder's sign-in and user-management log messages, drops the values in them.

    FAB 5 logs the whole `userinfo` dict, the username, and an email address at ERROR (for example
    "OAUTH userinfo does not have username or email %s", "Error creating a new OAuth user %s",
    "Multiple results found for user with email %s"), and the exception from a failed `add_user`, whose
    text includes the bound username, email and names. `SILENCE_FAB` only raises the level to ERROR,
    so these still reach stderr, and in Stage 2 the username is the Zitadel subject. Each
    placeholder becomes `[REDACTED]` and any traceback is dropped, so an operator still sees which
    step failed (#1140).
    """

    _PLACEHOLDER = re.compile(r"%[sdr]")

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = self._PLACEHOLDER.sub("[REDACTED]", str(record.msg))
        record.args = ()
        record.exc_info = None
        record.exc_text = None
        return True


for _fab_logger in (
    "flask_appbuilder.security.manager",
    "flask_appbuilder.security.sqla.manager",
):
    logging.getLogger(_fab_logger).addFilter(_ScrubFabSecurityLogs())


def _failure_location(exc: BaseException) -> str:
    """` at file.py:123` for the innermost frame of `exc`, or "" when it has no traceback.

    The place an error happened is what an operator needs and carries no data, unlike the exception
    text, so it is kept when the text and the traceback are dropped.
    """
    frames = traceback.extract_tb(exc.__traceback__)
    if not frames:
        return ""
    last = frames[-1]
    return f" at {os.path.basename(last.filename)}:{last.lineno}"


def log_error_type(message: str, exc: BaseException, *args: object) -> None:
    """Logs an error with the exception's type, never its text or traceback.

    A SQLAlchemy `DBAPIError` message includes the statement's bound parameters, and nothing in this
    deployment sets `hide_parameters`, so a traceback written during a database error can carry a
    subject id, a username, an email or SQL text (#1140). `message` takes `%s` placeholders for
    `args`; the exception type and the file and line it was raised at are appended.
    """
    logger.error(message + " (%s%s)", *args, type(exc).__name__, _failure_location(exc))


def log_audit_write_failure(action: str, exc: BaseException) -> None:
    """Logs that an audit write failed, without the exception's text or traceback.

    A SQLAlchemy `DBAPIError` message includes the statement's bound parameters, and nothing in this
    deployment sets `hide_parameters`. The parameters here are the audit row's `meta` JSON, whose
    `sql` field holds the user's SQL Lab query, so logging the exception would write query text to
    stderr during a brief database outage (#1140). The exception type is enough to triage.
    """
    logger.error(
        "failed to record '%s' in the platform audit store (%s)",
        action,
        type(exc).__name__,
    )


def build_reporting_audit_payload(action, record, kwargs=None, user=None, lookup_sql_fn=None):
    """The `metadata` of one audit row. No database access of its own."""
    record = record if isinstance(record, dict) else {}
    kwargs = kwargs if isinstance(kwargs, dict) else {}
    sql = record.get("sql")
    withheld = False
    if not sql and record.get("client_id") and lookup_sql_fn is not None:
        found = lookup_sql_fn(record.get("client_id"), user)
        if found is None:
            sql, withheld = "", True
        else:
            sql = found
    raw_sql = str(sql or "")
    redacted_sql = redact_sql_literals(raw_sql) if raw_sql else ""
    payload = {
        "action": action,
        # SQL Lab: the query text is the point of the record, "who
        # exported what", not just "who exported". Truncated so one
        # pathological query cannot bloat the audit table. Literals are
        # redacted before storage (#1139, ADR-019 criterion 11). Never taken
        # from a query the caller does not own (see _lookup_export_sql).
        "sql": str(redacted_sql)[:4000],
        "database_id": record.get("database_id") or kwargs.get("database_id"),
        "schema": record.get("schema"),
        "client_id": record.get("client_id"),
        "slice_id": kwargs.get("slice_id"),
        "duration_ms": kwargs.get("duration_ms"),
    }
    if raw_sql:
        payload["sql_hash"] = compute_sql_hash(raw_sql)
    if withheld:
        payload["sql_withheld"] = True
    if action == "reporting.exported" and not record.get("client_id"):
        # A chart export: say which chart and dataset, since it has no SQL.
        payload["export"] = chart_export_detail(
            record,
            kwargs.get("slice_id"),
            # POST shapes carry `result_format`; the GET carries `format`; the
            # real button's logged record carries neither, so ask the request.
            record.get("result_format") or record.get("format") or requested_result_format(),
        )
    return payload


_PRINCIPAL_ID_RE = re.compile(r"^[A-Za-z0-9_.:@-]{1,255}$")

_TENANT_ID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE
)


def _session_user():
    """The authenticated Superset user a query is running for, or None.

    Read from `flask.g.user`, which is what Superset itself authorises with and
    what it sets for the duration of SQL Lab execution (`override_user`). It is
    NOT read from flask_login's `current_user`: while SQL Lab runs a query that is
    unauthenticated, so a lookup through it found nobody, stamped no tenant, and
    SQL Lab returned zero rows (#716). Every identity lookup below shares this
    one resolver, so the tenant and the own-rows narrowing can never be resolved
    from different users.

    Falls back to `current_user` only when `g.user` is absent, which is an
    ordinary request. No user at all, or one who is not authenticated, is None.
    """
    try:
        from flask import g, has_app_context

        if not has_app_context():
            return None
        user = g.get("user", None)
        if user is None:
            from flask_login import current_user

            user = current_user
        if not getattr(user, "is_authenticated", False):
            return None
        return user
    except Exception as exc:  # noqa: BLE001
        # Still fails closed (no user, so no tenant is stamped), but logged, so an
        # unexpected error here is not mistaken for "this user has no tenant".
        log_error_type(
            "could not resolve the Superset user for this request; failing closed",
            exc,
        )
        return None


def _tenant_from_user_roles():
    """The tenant bound to the logged-in user, from their `tenant:<uuid>` role.

    Returns None when nobody is logged in, or when the account carries no such
    role — a user whose claims resolved to no tenant. Both must leave the
    connection unstamped so row-level security yields nothing.

    Exactly one is expected. More than one means a binding was not cleaned up,
    and guessing between them would be choosing whose data to show, so it
    refuses instead.
    """
    user = _session_user()
    if user is None:
        return None
    try:
        prefix = "tenant:"
        found = [
            r.name[len(prefix):]
            for r in getattr(user, "roles", []) or []
            if r.name.startswith(prefix)
        ]
    except Exception:  # noqa: BLE001
        return None

    if len(found) != 1:
        if found:
            logger.error(
                "user carries %d tenant roles; refusing to choose between them",
                len(found),
            )
        return None
    return found[0]


def _carries_tenant_role(user):
    """Whether the account holds any `tenant:` role, valid or not.

    Any such role, even a malformed one or two of them, means the account is
    bound to a tenant at login, so its tenant must come from that binding
    alone. A lookup that fails counts as bound: that only ever narrows.
    """
    try:
        return any(
            r.name.startswith("tenant:") for r in getattr(user, "roles", []) or []
        )
    except Exception:  # noqa: BLE001
        return True


def _own_rows_subject():
    """The subject id a logged-in session is narrowed to, if it is narrowed.

    Returns None for staff and for the embedded path, both of which see the
    whole tenant. The binding is a role added at login (`owuser:<subject>`), so
    its *absence* means tenant-wide — a lookup that fails therefore widens
    nothing, it simply leaves the session as broad as the tenant filter allows.
    """
    user = _session_user()
    if user is None:
        return None
    try:
        prefix = "owuser:"
        found = [
            r.name[len(prefix):]
            for r in getattr(user, "roles", []) or []
            if r.name.startswith(prefix)
        ]
    except Exception:  # noqa: BLE001
        return None

    if len(found) != 1:
        if found:
            logger.error(
                "session carries %d own-rows bindings; refusing to choose", len(found)
            )
            # Two bindings is a broken account, and picking one would be
            # choosing whose rows to show. Returning a value that matches
            # nothing is the safe reading of an ambiguous session.
            return "__ambiguous__"
        return None
    return found[0]


def _tenant_from_guest_token(security_manager):
    """The tenant of the embedded viewer, read from their signed guest token.

    Returns None whenever there is no request, no token, or a token that does
    not verify — every one of which must leave the connection without a tenant
    rather than guess at one.
    """
    try:
        from flask import has_request_context, request

        if not has_request_context():
            return None
        guest_user = security_manager.get_guest_user_from_request(request)
    except Exception:  # noqa: BLE001
        # A malformed or expired token raises here. That is a caller with no
        # provable tenant, which is exactly the case that must see no rows.
        return None

    if guest_user is None:
        return None
    return getattr(guest_user, "username", None)


def reporting_binding_sig(tenant_id, scope="tenant", user_id=""):
    """HMAC-SHA256 hex over `tenant|scope|user_id`, as verified by the
    database's reporting_bound_tenant() (migration 0128). The canonical string
    must match that function exactly: scope defaults to 'tenant' and user_id to
    '' when the connection is not narrowed to its own rows."""
    message = f"{tenant_id}|{scope}|{user_id}".encode("utf-8")
    return hmac.new(
        REPORTING_BINDING_SECRET.encode("utf-8"), message, hashlib.sha256
    ).hexdigest()


def DB_CONNECTION_MUTATOR(  # noqa: N802  (name fixed by Superset's config contract)
    sqlalchemy_url,
    params,
    username,
    security_manager,
    source,
):
    """Stamp the caller's tenant onto the connection, so platform RLS applies."""
    # The username is the tenant only on the embedded path, where it is the
    # guest pass the API minted. For a signed-in Stage 2 user Superset passes
    # their own login name here, which comes from Zitadel and can be anything,
    # including another tenant's id: trusting it stamped that tenant, with a
    # valid binding signature (ST17 T8). A signed-in user's tenant comes only
    # from the `tenant:` role bound at login, below.
    signed_in = _session_user()
    bound_by_role = False
    if signed_in is not None and not getattr(signed_in, "is_guest_user", False):
        tenant_id = ""
        bound_by_role = _carries_tenant_role(signed_in)
    else:
        tenant_id = str(username) if username else ""

    if not _TENANT_ID_RE.match(tenant_id) and not bound_by_role:
        # Not every query arrives carrying the viewer's identity. Superset runs
        # a dashboard-level query — a native filter loading its dropdown values
        # — as the *dashboard owner* rather than the guest, so `username` here
        # is the service account and carries no tenant. Without this branch
        # those queries got no tenant stamped and RLS returned nothing, which
        # showed up as filter dropdowns that were simply empty.
        #
        # The guest's tenant is still recoverable, from the guest token on the
        # request. That is the same source the per-chart path already trusts,
        # and it is verified the same way: get_guest_user_from_request() checks
        # the token's signature against GUEST_TOKEN_JWT_SECRET before returning
        # anything, so a forged or edited token yields nothing rather than a
        # tenant of the caller's choosing.
        #
        # Skipped for a signed-in user bound to a tenant: the header is the
        # caller's to set, so an analyst of tenant A sending a pass minted for
        # tenant B would otherwise be stamped B and could write any SQL against
        # B's rows. Their tenant is their role, below, and nothing else.
        tenant_id = _tenant_from_guest_token(security_manager) or ""

    if not _TENANT_ID_RE.match(tenant_id):
        # Stage 2: a logged-in analyst writing their own SQL. Their tenant is
        # bound to the account at login as a `tenant:<uuid>` role, so it is read
        # back from the session rather than from the connection's username.
        #
        # This is what makes "whatever query they write" safe (spec R2): the
        # scoping is stamped on the connection before their SQL runs, so it
        # applies to a hand-written join the same way it applies to a chart.
        tenant_id = _tenant_from_user_roles() or ""

    if not _TENANT_ID_RE.match(tenant_id):
        # Deliberately no fallback value. Leaving the setting unset is what
        # makes an unidentified caller see nothing instead of everything.
        if username:
            # Expected for service-account metadata calls (listing a
            # dashboard's datasets, provisioning), which read Superset's own
            # catalogue rather than tenant rows. Logged at info, not warning,
            # so a genuinely unidentified data query stands out instead of
            # being buried in routine noise.
            logger.info(
                "reporting connection carries no tenant — app.tenant_id "
                "left unset, so RLS returns no rows",
            )
        return sqlalchemy_url, params

    # The regex above is the whole defence against injecting extra options into
    # this string — it permits only hex digits and hyphens, so there is no way
    # to terminate the option and append another.
    connect_args = params.setdefault("connect_args", {})
    existing_options = connect_args.get("options", "")
    tenant_option = f"-c app.tenant_id={tenant_id}"

    # A non-staff session is narrowed to its own tickets, by the database rather
    # than by the query. Stamped here so it applies to a chart and to SQL the
    # user wrote themselves in exactly the same way — the embedded dashboards
    # achieve this with a clause in the guest token, which SQL Lab has no
    # equivalent of (migration 0116).
    subject = _own_rows_subject()
    scope, bound_user = "tenant", ""
    if subject and _PRINCIPAL_ID_RE.match(subject):
        scope, bound_user = "own", subject
        tenant_option += (
            f" -c app.reporting_scope=own -c app.reporting_user_id={subject}"
        )
    elif subject:
        # An unusable binding must not fall back to tenant-wide: scope to a
        # subject nothing matches, so the session sees nothing at all.
        scope, bound_user = "own", "-"
        tenant_option += " -c app.reporting_scope=own -c app.reporting_user_id=-"

    # The settings above are ordinary session settings, which a session can
    # change after connect. The signature binds all three: the database
    # recomputes it from the current values and returns no rows on mismatch
    # (migration 0128). Hex only, so it cannot break out of the options string.
    tenant_option += (
        f" -c app.reporting_binding_sig="
        f"{reporting_binding_sig(tenant_id, scope, bound_user)}"
    )
    connect_args["options"] = (
        f"{existing_options} {tenant_option}".strip() if existing_options else tenant_option
    )
    return sqlalchemy_url, params


# ─── Caching ────────────────────────────────────────────────────────────────
# Query results live here, outside the tables the SQL grant governs — so tenant
# data exists in Redis too. The TTL is therefore a retention decision, not just
# a performance one: it bounds how long a purged tenant's rows can survive a
# GDPR deletion (spec T25c).
_REDIS_URL = os.environ["REDIS_URL"]

CACHE_CONFIG = {
    "CACHE_TYPE": "RedisCache",
    "CACHE_DEFAULT_TIMEOUT": 300,
    "CACHE_KEY_PREFIX": "superset_",
    "CACHE_REDIS_URL": _REDIS_URL,
}

DATA_CACHE_CONFIG = {
    "CACHE_TYPE": "RedisCache",
    "CACHE_DEFAULT_TIMEOUT": 300,
    "CACHE_KEY_PREFIX": "superset_data_",
    "CACHE_REDIS_URL": _REDIS_URL,
}
# Tenant scoping is applied by the database per connection, so it is not part
# of Superset's chart-data cache key. Embedded (Stage 1) keys still differ per
# tenant through the guest token's RLS clauses; logged-in Stage 2 sessions have
# no such clause, so two tenants running the same query could share a cached
# result. With SSO enabled, chart data is therefore not cached. Keying the cache
# per tenant would mean patching how Superset builds its cache keys.
if os.environ.get("SUPERSET_OAUTH_CLIENT_ID", "").strip():
    DATA_CACHE_CONFIG = {"CACHE_TYPE": "NullCache"}

# ─── Embedding origins ──────────────────────────────────────────────────────
# The admin-ui origin that may frame a dashboard. Anything wider would let a
# hostile page frame the embed and relay a live pass within its lifetime.
_ADMIN_UI_ORIGIN = os.environ.get("SUPERSET_EMBED_ORIGIN", "http://localhost:3001")

ENABLE_CORS = True
CORS_OPTIONS = {
    "supports_credentials": True,
    # Only the headers the embed SDK and Superset's API use. A wildcard, with
    # credentials allowed, would let the permitted origin send any custom
    # header that might change server-side behaviour.
    "allow_headers": [
        "Authorization",
        "Content-Type",
        "X-CSRFToken",
        "X-GuestToken",
        "X-Requested-With",
    ],
    "resources": ["*"],
    "origins": [_ADMIN_UI_ORIGIN],
}

# ── Security headers (Talisman) ──────────────────────────────────────────────
#
# On, with Superset's own default policy (config.py TALISMAN_CONFIG), changed
# in exactly the two places embedding needs. Turning Talisman off entirely
# would also drop X-Content-Type-Options, Referrer-Policy and the rest of the
# content security policy, including on the standalone login page.
#
#   frame_options None            X-Frame-Options only knows DENY/SAMEORIGIN,
#                                 either of which blocks the admin-ui iframe.
#   frame-ancestors [origin]      the modern replacement: only admin-ui (and
#                                 Superset itself) may frame these pages, the
#                                 same single origin CORS allows above.
#
# Read from Superset's config module, which has already defined its defaults
# by the time this file is imported, so the policy tracks Superset upgrades
# instead of freezing a copy here.
import copy as _copy
import sys as _sys

_superset_config = _sys.modules.get("superset.config")
_default_talisman = getattr(_superset_config, "TALISMAN_CONFIG", None)
if not isinstance(_default_talisman, dict):
    raise RuntimeError(
        "superset.config.TALISMAN_CONFIG not found; refusing to start with "
        "security headers in an unknown state"
    )
TALISMAN_ENABLED = True
TALISMAN_CONFIG = _copy.deepcopy(_default_talisman)
TALISMAN_CONFIG["frame_options"] = None
TALISMAN_CONFIG.setdefault("content_security_policy", {})
TALISMAN_CONFIG["content_security_policy"]["frame-ancestors"] = [
    "'self'",
    _ADMIN_UI_ORIGIN,
]
# Superset switches to TALISMAN_DEV_CONFIG in debug mode; without the same
# two changes there, a debug instance would refuse to be framed.
TALISMAN_DEV_CONFIG = _copy.deepcopy(TALISMAN_CONFIG)

# ── Date range ───────────────────────────────────────────────────────────────
#
# No custom quick-pick buttons: Superset's Common-tab presets (Last day/week/
# month/quarter/year) are hardcoded in the compiled frontend bundle with no
# config override — checked directly against the shipped assets, not assumed.
# `COMMON_TIME_RANGES` was tried here and removed: it is not a real Superset
# setting, and it was a no-op.
#
# What does work, verified live against the reporting connection: typing a
# relative phrase into the filter's Custom/Advanced tab. "Last 7 days",
# "Last 14 days", "previous calendar month" and "Year to date" (calendar year;
# there is no native financial-year variant) all parse and filter correctly.
# That is the supported path today — a decision, not a placeholder for a future
# fix, per 2026-09-17.
DEFAULT_TIME_FILTER = "No filter"

# ── Chart colour scheme ──────────────────────────────────────────────────────
#
# EXTRA_CATEGORICAL_COLOR_SCHEMES, confirmed as a real Superset key (config.py),
# registers a named scheme charts can select. Set as the platform default below
# so every chart in tiles.yaml picks it up without naming it per tile.
#
# Ordered so the first colours carry the meanings people already read from the
# app: teal for the primary/normal case, then a red/amber/green triad matching
# the table's own conditional formatting (migration reasoning: one colour
# language across tables and charts, not two).
EXTRA_CATEGORICAL_COLOR_SCHEMES = [
    {
        "id": "openwind",
        "description": "OpenWind brand palette",
        "label": "OpenWind",
        "colors": [
            "#22BFB2",  # accent teal — primary series
            "#EA3E5B",  # error red — breach / urgent
            "#F38516",  # warning amber — due soon
            "#20B670",  # success green — on track / closed
            "#4A5BD4",  # secondary blue
            "#8B5CF6",  # violet
            "#F2B705",  # gold
            "#6B7280",  # neutral grey — "not set" / unknown categories
        ],
    }
]

# There is no global default-scheme config: verified against config.py, a
# chart's colour scheme is its own `color_scheme` param, not a platform
# setting. Every chart in tiles.yaml therefore sets `color_scheme: openwind`
# itself rather than relying on one that does not exist here.

# ── Appearance ───────────────────────────────────────────────────────────────
#
# The dashboard renders inside an iframe on another origin, so the host page
# cannot restyle it — cross-origin CSS is not reachable, by design. Anything
# that should match the host has to be set here, on Superset's own side.
#
# Both a light and a dark theme are defined, and defining both is what makes
# the embed switchable: with only one, Superset pins every viewer to it and the
# SDK's setThemeMode() has nothing to switch between. The host drives the
# choice (apps/admin-ui/src/pages/reporting.tsx) so the panel follows the
# app's own toggle instead of keeping its own.
#
# Ant Design token format (Superset 6). Values are the host's own tokens from
# apps/admin-ui/src/index.css, converted from HSL:
#   --accent-primary hsl(175,70%,44%)  -> #22BFB2
#   --bg-primary     hsl(222,16%,14%)  -> #1E2129   (dark)
#   --text-primary   hsl(0,0%,94%)     -> #F0F0F0   (dark)
#   --bg-primary     hsl(0,0%,100%)    -> #FFFFFF   (light)
#   --text-primary   hsl(225,25%,10%)  -> #131620   (light)
#   --radius-md      12px
_OPENWIND_TOKENS = {
    "colorPrimary": "#22BFB2",
    "colorSuccess": "#20B670",
    "colorWarning": "#F38516",
    "colorError": "#EA3E5B",
    "borderRadius": 8,
    # One step up from Ant's 14px default. Chart text is read at a glance and
    # from further away than form text, and the axis is the smallest thing on
    # the tile that still has to be legible.
    "fontSize": 15,
    "fontFamily": (
        "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, "
        "sans-serif"
    ),
}

# Chart axis labels read from `colorText` and `colorTextSecondary` (confirmed
# against the running build's own chart code, not inferred). Ant Design derives
# those from colorTextBase at reduced opacity — secondary lands near 65% — which
# is fine for incidental UI text and too faint for an axis, where the label is
# the only thing naming what a bar means.
#
# So both are pinned to this app's real text colours instead of being left to
# derive, with secondary raised to full-strength primary: an axis label is
# primary information here, not a subtitle. Tertiary keeps the app's secondary
# tone for genuinely incidental text, so the whole thing does not flatten into
# one weight.
THEME_DEFAULT = {
    "algorithm": "default",
    "token": {
        **_OPENWIND_TOKENS,
        "colorBgBase": "#FFFFFF",
        "colorTextBase": "#131620",
        "colorText": "#131620",
        "colorTextSecondary": "#131620",
        "colorTextTertiary": "#555B6D",
        "colorTextDescription": "#555B6D",
        "colorBorder": "#A7ADBE",
        "colorSplit": "#D9DDE6",
    },
}

THEME_DARK = {
    "algorithm": "dark",
    "token": {
        **_OPENWIND_TOKENS,
        "colorBgBase": "#1E2129",
        "colorTextBase": "#F0F0F0",
        "colorText": "#F0F0F0",
        "colorTextSecondary": "#F0F0F0",
        "colorTextTertiary": "#B6BAC3",
        "colorTextDescription": "#B6BAC3",
        "colorBorder": "#5A6172",
        "colorSplit": "#3A404E",
    },
}

# Off, not left at Superset's own default (which is True). With it on, a live
# theme switch (what the embedded SDK's setThemeMode triggers) is served via
# GET /api/v1/theme/system rather than read straight out of THEME_DEFAULT/
# THEME_DARK above — and the embedded guest role has no permission to call
# that endpoint (confirmed: bootstrap logs "permissions not found in this
# Superset build: ['can_read on ThemeRestApi']", so it cannot be granted
# either). The result was a toggle that silently did nothing for every
# embedded viewer. This deployment has no Superset-side theme-editing UI to
# offer anyway — the host app is the only thing that ever picks light/dark
# (reporting.tsx) — so the admin-UI theme picker this flag turns on has
# nothing to do here. With it off, theme resolution reads THEME_DEFAULT/
# THEME_DARK directly, no DB lookup, no permission required.
ENABLE_UI_THEME_ADMINISTRATION = False


# ── Stage 2: Zitadel login, for users who write their own queries ────────────
#
# Stage 1 needs none of this — nobody reaches Superset, and the only identity is
# a guest token our API mints per request. Stage 2 puts Superset on its own URL
# with a real login, which changes the threat model completely: the user picks
# the query, so every table the connection can read is reachable.
#
# Off unless SUPERSET_OAUTH_CLIENT_ID is set. An unconfigured deployment keeps
# database login and only the embedded path, rather than half-opening a door.
_OAUTH_CLIENT_ID = os.environ.get("SUPERSET_OAUTH_CLIENT_ID", "").strip()

if _OAUTH_CLIENT_ID:
    from flask_appbuilder.security.manager import AUTH_OAUTH

    AUTH_TYPE = AUTH_OAUTH

    # First login creates the Superset user. The role it lands in grants
    # nothing: authorization comes from the Zitadel claim below, and a user
    # whose claims carry no reporting role must end up able to log in and see
    # nothing, rather than be indistinguishable from a user who does.
    AUTH_USER_REGISTRATION = True
    AUTH_USER_REGISTRATION_ROLE = "ReportingNoAccess"

    # Re-evaluated every login, not just at registration. Without this a role
    # removed in Zitadel keeps working in Superset until someone edits the
    # account by hand — access outliving the grant that justified it.
    AUTH_ROLES_SYNC_AT_LOGIN = True

    # Zitadel role -> Superset role. Only the analyst role gets query access;
    # everything else falls through to the no-access role above.
    #
    # Every role that should reach reporting at all maps to ReportingAnalyst
    # -- that is what SQL Lab and row-scoped charts run on, and row-level
    # visibility is decided in the database (migration 0116), not here. A
    # role that granted "sees everything" would put the tenant/own boundary
    # back into configuration, where a hand-written query can step around it.
    #
    # ReportingStaff is additional and separate (docs/specs/
    # superset-standalone-with-zitadel.md T18): a pure dashboard-visibility
    # marker, not a data-access grant. Only staff hold it, and only "My
    # Organisation Overview" is gated on it (bootstrap.py) — matching the
    # embedded path, where the tenant-wide dashboard is 403'd server-side
    # for non-staff (guest-token.ts), rather than relying solely on
    # migration 0116's row-scoping to make an org-wide dashboard being
    # openable at all "safe enough" for a non-staff login.
    AUTH_ROLES_MAPPING = {
        "admin": ["ReportingAnalyst", "ReportingStaff"],
        "agent": ["ReportingAnalyst", "ReportingStaff"],
        "user": ["ReportingAnalyst"],
    }

    # Roles whose holders see the whole tenant. Anyone else is narrowed to the
    # tickets they raised or were assigned — the same rule the embedded
    # "My Performance" dashboard applies, moved somewhere SQL Lab cannot avoid.
    STAFF_ROLE_KEYS = {"admin", "agent", "superadmin"}
    OWN_ROWS_ROLE_PREFIX = _OWN_ROWS_PREFIX

    _OAUTH_ISSUER = os.environ.get("SUPERSET_OAUTH_ISSUER", "http://localhost:8080")
    # The browser is redirected to the public issuer; the container fetches
    # tokens and keys over the Docker network. Using one URL for both breaks
    # whichever side cannot resolve it.
    _OAUTH_INTERNAL = os.environ.get(
        "SUPERSET_OAUTH_INTERNAL_ISSUER", _OAUTH_ISSUER
    )
    # The Host to present when talking to the internal address. Defaults to the
    # public issuer's host, because that is the name the identity provider
    # actually answers to.
    _OAUTH_HOST_HEADER = os.environ.get(
        "SUPERSET_OAUTH_HOST_HEADER",
        _OAUTH_ISSUER.split("://", 1)[-1].rstrip("/"),
    )

    OAUTH_PROVIDERS = [
        {
            "name": "zitadel",
            "icon": "fa-key",
            "token_key": "access_token",
            "remote_app": {
                "client_id": _OAUTH_CLIENT_ID,
                "client_secret": os.environ.get("SUPERSET_OAUTH_CLIENT_SECRET", ""),
                "api_base_url": f"{_OAUTH_INTERNAL}/",
                "access_token_url": f"{_OAUTH_INTERNAL}/oauth/v2/token",
                "authorize_url": f"{_OAUTH_ISSUER}/oauth/v2/authorize",
                "jwks_uri": f"{_OAUTH_INTERNAL}/oauth/v2/keys",
                "server_metadata_url": f"{_OAUTH_INTERNAL}/.well-known/openid-configuration",
                "client_kwargs": {
                    # The roles claim rides on the token; without the project
                    # scope Zitadel omits it and every user looks unprivileged.
                    # `urn:zitadel:iam:user:resourceowner` is what makes
                    # Zitadel include the org claim. Without it userinfo comes
                    # back with no resourceowner id, the org cannot be mapped to
                    # a tenant, and the session ends up bound to no tenant —
                    # which fails closed as zero rows everywhere, so it presents
                    # as "logged in, dashboards load, nothing in them".
                    "scope": (
                        "openid profile email "
                        "urn:zitadel:iam:user:resourceowner"
                    ),
                    # Zitadel resolves which instance a request is for from the
                    # Host header, and answers only to its own domains
                    # (`localhost` here). Superset reaches it over the Docker
                    # network as `zitadel`, a name Zitadel does not recognise —
                    # so the address and the Host have to differ: connect to the
                    # container, ask for the domain. Without this every login
                    # fails at the discovery fetch with a 404 that looks like a
                    # missing endpoint rather than a rejected hostname.
                    "headers": {"Host": _OAUTH_HOST_HEADER},
                },
            },
        }
    ]

    # Sessions are the revocation boundary here. Stage 1 bounds exposure to the
    # 60s life of a minted pass; a browser session has no such bound, so both
    # numbers are stated rather than left to defaults (spec §C "session", P5).
    PERMANENT_SESSION_LIFETIME = timedelta(
        minutes=int(os.environ.get("SUPERSET_SESSION_MAX_MINUTES", "480"))
    )
    SESSION_REFRESH_EACH_REQUEST = False

    # ── Tenant binding for query-writing users ───────────────────────────────
    #
    # The embedded path carries the tenant in the guest token's username, which
    # the connection mutator stamps onto the connection. A Stage 2 user has a
    # real Superset account instead, whose username is their Zitadel subject — so
    # without this the mutator finds no tenant, leaves app.tenant_id unset, and
    # every query returns nothing. Fail-closed, but also unusable.
    #
    # The tenant is therefore bound to the account at login, as a role named
    # `tenant:<uuid>`. Using Superset's own role model rather than a side table
    # means the binding is visible in the security UI, moves with the account,
    # and is re-evaluated on every login like any other role.
    #
    # Derived from the Zitadel org claim each time, never selectable and never
    # defaulted: a login whose claims resolve to no tenant keeps no tenant role,
    # so it sees zero rows rather than someone else's.
    TENANT_ROLE_PREFIX = "tenant:"

    from superset.security import SupersetSecurityManager

    class OpenWindSecurityManager(SupersetSecurityManager):
        """Binds each OAuth login to exactly one tenant."""

        def oauth_user_info(self, provider, response=None):
            if provider != "zitadel":
                return {}
            me = self.appbuilder.sm.oauth_remotes[provider].get("oidc/v1/userinfo")
            # A token Zitadel refuses (forged, edited or expired) yields no
            # identity at all. Its error body must not be read as claims: login
            # then failed only because Flask-AppBuilder happens to refuse an
            # empty username, not because this code refused it.
            if getattr(me, "status_code", None) != 200:
                logger.warning("userinfo refused with status %s; login denied",
                               getattr(me, "status_code", None))
                return {}
            data = me.json()
            # Zitadel namespaces both claims; neither has a short alias, so the
            # full URNs are the contract here.
            org_id = data.get("urn:zitadel:iam:user:resourceowner:id") or ""
            # Claim *names* only, never values: which claims arrived is the
            # thing that explains a session bound to no tenant, and it is not
            # recoverable after the fact. A missing org claim usually means the
            # resourceowner scope was not requested or not granted.
            if not org_id:
                # The opaque subject id, never `preferred_username`: that is usually a
                # login name or an email address, and these lines are never erased.
                logger.warning(
                    "userinfo for subject '%s' carried no org claim; claims present: %s",
                    data.get("sub"),
                    sorted(data.keys()),
                )
            roles = list(
                (data.get("urn:zitadel:iam:org:project:roles") or {}).keys()
            )
            # An address Zitadel has not verified is not applied, at account
            # creation or at the refresh below: a person must not be able to put
            # an address they do not hold on a Superset account. Strictly `true`:
            # a missing claim or a non-boolean value counts as unverified. Empty
            # here means Flask-AppBuilder stores its own placeholder for a new
            # account and the refresh leaves an existing account's email alone.
            email = data.get("email", "")
            if email and data.get("email_verified") is not True:
                logger.info(
                    "userinfo for subject '%s' carried a contact address that is not verified; "
                    "it is not applied",
                    data.get("sub"),
                )
                email = ""
            return {
                # The subject id, not the login name: entity_instances stores
                # `created_by`/`assigned_to` as the Zitadel subject, so that is
                # what any per-user comparison has to be made against.
                "subject_id": data.get("sub") or "",
                # The subject, not `preferred_username` (#1303): a login name is unique per
                # Zitadel organisation, not across them, and keying the account on it handed one
                # organisation's account to another's namesake. The subject is unique everywhere,
                # and Superset no longer holds a login name or an email address as an identifier.
                # An existing account named after a login name is renamed at its next login, found
                # by its `owsub:` marker (_lookup_for_subject). No subject means no username, which
                # Flask-AppBuilder refuses.
                "username": data.get("sub") or "",
                "email": email,
                "first_name": data.get("given_name", ""),
                "last_name": data.get("family_name", ""),
                "role_keys": roles,
                "org_id": org_id,
            }

        def _tenant_for_org(self, org_id):
            """Ask the database which tenant an org maps to.

            Through tenant_for_org(), not a SELECT on `tenants`: the reporting
            role cannot read that table by design (migration 0113), and this
            asks the one question Stage 2 needs without handing back the rest.
            """
            if not org_id:
                return None
            from superset import db as _db
            from superset.models.core import Database
            from sqlalchemy import text as _text

            database = (
                _db.session.query(Database)
                .filter_by(database_name=os.environ.get(
                    "SUPERSET_REPORTING_DB_NAME", "OpenWind Platform"))
                .one_or_none()
            )
            if database is None:
                return None
            try:
                with database.get_sqla_engine() as engine:
                    with engine.connect() as conn:
                        row = conn.execute(
                            _text("SELECT public.tenant_for_org(:org)"),
                            {"org": org_id},
                        ).fetchone()
                return str(row[0]) if row and row[0] else None
            except Exception as exc:  # noqa: BLE001
                log_error_type("tenant lookup failed for org %s", exc, org_id)
                return None

        def _refresh_profile(self, user, userinfo):
            """Copy the current name and email from the claims onto the account.

            Flask-AppBuilder sets them only when it creates the account, so a
            name or email corrected in Zitadel never reached Superset (spec F8,
            R9: the right to correction). A claim that is missing or empty is
            not applied, so a thin token cannot blank a field. Email is unique
            here: if another account already holds the new one, the old email is
            kept and the clash logged by account id, rather than failing the
            login. Ids only in the log, never a name or an email.

            The lookup and the write are not atomic: two logins can both see the
            address free. So the email is written in a savepoint; if the unique
            constraint refuses it, only that savepoint is rolled back (the name
            stays refreshed) and the login still succeeds instead of failing
            with a 500 at the final commit.
            """
            from sqlalchemy.exc import IntegrityError
            from superset import db as _db

            for field in ("first_name", "last_name"):
                value = (userinfo.get(field) or "").strip()
                if value and getattr(user, field, None) != value:
                    setattr(user, field, value)
            email = (userinfo.get("email") or "").strip()
            if email and getattr(user, "email", None) != email:
                holder = self.find_user(email=email)
                if holder is not None and holder.id != user.id:
                    logger.warning(
                        "login: the new contact address is already held by account %s; "
                        "account %s keeps its old one",
                        holder.id, user.id,
                    )
                    return
                try:
                    # Flushed when the block ends; a refusal rolls back only
                    # this savepoint and expires the account, so it reloads
                    # with its old email.
                    with _db.session.begin_nested():
                        user.email = email
                except IntegrityError:
                    logger.warning(
                        "login: the new contact address was taken by another account "
                        "during this login; account %s keeps its old one",
                        user.id,
                    )

        def _accounts_for_subject(self, subject):
            """Every account carrying this subject's `owsub:` marker (normally one).

            By the role, not a join: `ab_role.name` is unique and indexed, so
            this is one indexed lookup plus the role's own `user` relationship,
            through the same `find_role` the login already uses to set the marker.
            """
            role = self.find_role(f"{SUBJECT_ROLE_PREFIX}{subject}")
            return list(role.user) if role is not None else []

        @staticmethod
        def _subject_markers(user):
            return {
                r.name[len(SUBJECT_ROLE_PREFIX):]
                for r in user.roles
                if r.name.startswith(SUBJECT_ROLE_PREFIX)
            }

        @staticmethod
        def _is_managed_account(user):
            """True when every role on the account is one this sign-in itself hands out.

            An account with no `owsub:` marker is adopted by a login with the same
            name, as Flask-AppBuilder always did. That must not reach an account
            made some other way (the bootstrap admin, a hand-made local account):
            its roles are replaced from the claims at login and it would lose
            them. Such an account holds a role this code never assigns.
            """
            handed_out = {name for names in AUTH_ROLES_MAPPING.values() for name in names}
            handed_out.add(AUTH_USER_REGISTRATION_ROLE)
            prefixes = (TENANT_ROLE_PREFIX, OWN_ROWS_ROLE_PREFIX, SUBJECT_ROLE_PREFIX)
            return all(
                r.name in handed_out or r.name.startswith(prefixes) for r in user.roles
            )

        def _lookup_for_subject(self, subject, username):
            """Which existing account this login belongs to: `(lookup, rename_to)`.

            Flask-AppBuilder finds the account by username alone. Two things
            follow from that, and this answers both by the stable Zitadel
            subject (the `owsub:` marker every login has carried since #799):

            - a person whose login name changed in Zitadel would get a second
              account, leaving the first one with their old name, email and saved
              work and no longer refreshed (#1222). The account carrying their
              subject is used instead, and renamed to the new login name when
              that name is free;
            - a login name is unique per Zitadel organisation, not across them,
              and a name can be reused after someone is renamed. A name held by an
              account carrying a *different* subject belongs to someone else:
              the login is refused (`lookup` is None) rather than handed that
              person's account and saved work. An account with no marker predates
              #799 and is adopted, as before.

            `lookup` is the username Flask-AppBuilder should look up; `rename_to`
            is the new login name to apply afterwards, or None. Ids only in the
            log, never a name.
            """
            holders = self._accounts_for_subject(subject)
            named = self.find_user(username=username)

            if named is not None:
                markers = self._subject_markers(named)
                if markers and subject not in markers:
                    logger.warning(
                        "login refused: the login name is held by account %s, which "
                        "belongs to a different subject; subject '%s'",
                        named.id, subject,
                    )
                    return None, None
                if not markers and not holders and not self._is_managed_account(named):
                    logger.warning(
                        "login refused: the login name is held by account %s, which "
                        "has roles this sign-in does not manage; subject '%s'",
                        named.id, subject,
                    )
                    return None, None

            if len(holders) > 1:
                logger.warning(
                    "subject '%s' has %d accounts (ids %s): an earlier login-name "
                    "change created a duplicate; the one named like the login, "
                    "else the most recent login, is used",
                    subject, len(holders), sorted(h.id for h in holders),
                )

            if named is not None and any(h.id == named.id for h in holders):
                return username, None
            if not holders:
                return username, None

            target = max(
                holders,
                key=lambda h: (getattr(h, "last_login", None) is not None,
                               getattr(h, "last_login", None) or 0, h.id),
            )
            if named is not None:
                # The new name is already held by an account with no marker, so
                # the rename cannot happen; the person keeps their own account.
                logger.warning(
                    "login: the new login name is held by account %s; account %s "
                    "keeps its old one",
                    named.id, target.id,
                )
                return target.username, None
            return target.username, username

        def _follow_login_name(self, user, username):
            """Rename the account to the login name Zitadel now has.

            Written in a savepoint, like the email: two logins can both see the
            name free, and a refusal by the unique constraint must not fail the
            login.
            """
            from sqlalchemy.exc import IntegrityError
            from superset import db as _db

            if not username or getattr(user, "username", None) == username:
                return
            old_placeholder = f"{user.username}@email.notfound".lower()
            try:
                with _db.session.begin_nested():
                    # Flask-AppBuilder's placeholder for an account with no email
                    # carries the username, and email is unique: left behind, it
                    # would block the next person given the old login name.
                    if (getattr(user, "email", "") or "").lower() == old_placeholder:
                        user.email = f"{username}@email.notfound"
                    user.username = username
            except IntegrityError:
                logger.warning(
                    "login: the new login name was taken by another account during "
                    "this login; account %s keeps its old one",
                    user.id,
                )

        def auth_user_oauth(self, userinfo):
            subject = userinfo.get("subject_id") or ""
            username = userinfo.get("username") or ""
            rename_to = None
            if subject and username and _PRINCIPAL_ID_RE.match(subject):
                lookup, rename_to = self._lookup_for_subject(subject, username)
                if lookup is None:
                    return None
                if lookup != username:
                    userinfo = {**userinfo, "username": lookup}

            user = super().auth_user_oauth(userinfo)
            if user is None:
                return None

            if rename_to:
                self._follow_login_name(user, rename_to)
            self._refresh_profile(user, userinfo)

            tenant_id = self._tenant_for_org(userinfo.get("org_id"))

            # Rebuilt from scratch each login rather than added to: a user moved
            # between orgs must lose the old binding, and leaving a stale
            # tenant role attached would be exactly the access-outlives-the-grant
            # problem AUTH_ROLES_SYNC_AT_LOGIN exists to prevent.
            user.roles = [
                r for r in user.roles
                if not r.name.startswith(TENANT_ROLE_PREFIX)
            ]

            # Rebuilt each login for the same reason as the tenant role: a
            # promotion or demotion in Zitadel has to take effect on the next
            # login rather than persisting until someone edits the account.
            user.roles = [
                r for r in user.roles
                if not r.name.startswith(OWN_ROWS_ROLE_PREFIX)
            ]
            # The subject marker is rebuilt each login too, so it can never
            # point at a subject the account no longer has.
            user.roles = [
                r for r in user.roles
                if not r.name.startswith(SUBJECT_ROLE_PREFIX)
            ]
            # The registration role is a starting point, not a permanent mark.
            # AUTH_USER_REGISTRATION_ROLE puts every first-time login into
            # ReportingNoAccess, and FAB's role sync adds the mapped roles
            # alongside it rather than replacing it — so both accounts on this
            # instance ended up holding ReportingNoAccess *and* ReportingAnalyst
            # at the same time. It grants nothing, so nobody noticed, but it
            # makes the one signal that is supposed to mean "this login resolved
            # to no access" true of every login, including the privileged ones.
            #
            # Dropped only when a real role is present. A login whose claims map
            # to nothing keeps it, which is the case it exists for.
            mapped = {
                name
                for names in AUTH_ROLES_MAPPING.values()
                for name in names
            }
            if any(r.name in mapped for r in user.roles):
                user.roles = [
                    r for r in user.roles
                    if r.name != AUTH_USER_REGISTRATION_ROLE
                ]

            claimed = set(userinfo.get("role_keys") or [])
            subject = userinfo.get("subject_id") or ""
            if not (claimed & STAFF_ROLE_KEYS) and subject:
                # Non-staff: pin the subject the database will scope rows to.
                # Absence of this role is what means "whole tenant", so it is
                # added rather than a flag being cleared — a failure to write it
                # leaves the account narrower, never wider.
                own_role_name = f"{OWN_ROWS_ROLE_PREFIX}{subject}"
                own_role = self.find_role(own_role_name) or self.add_role(own_role_name)
                user.roles.append(own_role)

            if subject and _PRINCIPAL_ID_RE.match(subject):
                # Every user, staff included: the audit trail is keyed to this.
                # It carries no permissions, so adding it cannot widen access.
                marker_name = f"{SUBJECT_ROLE_PREFIX}{subject}"
                marker = self.find_role(marker_name) or self.add_role(marker_name)
                user.roles.append(marker)

            if tenant_id and _TENANT_ID_RE.match(tenant_id):
                role_name = f"{TENANT_ROLE_PREFIX}{tenant_id}"
                role = self.find_role(role_name) or self.add_role(role_name)
                user.roles.append(role)
            else:
                logger.warning(
                    "login for subject '%s' resolved to no tenant — session will see no rows",
                    userinfo.get("subject_id"),
                )

            # Superset's own session, not the security manager's: FAB moved
            # `get_session` between versions and it is absent here, which failed
            # the login at the very last step with a 500 after the token
            # exchange had already succeeded.
            from superset import db as _db

            _db.session.commit()
            return user

    CUSTOM_SECURITY_MANAGER = OpenWindSecurityManager

    # ── Query and export audit ───────────────────────────────────────────────
    #
    # Superset keeps its own action log, and the spec is explicit that it is not
    # an audit trail: a Superset admin can edit or purge it, and it sits outside
    # the platform's retention and erasure guarantees (spec §C "audit trail",
    # R7). So query and export events are also appended to the platform's own
    # append-only store.
    #
    # Written through record_reporting_audit() (migration 0115), not a direct
    # INSERT: the reporting role can read six tables and write none, and that
    # stays true. The function fixes the action to the reporting vocabulary, so
    # this path cannot forge a record about a ticket.
    #
    # Best-effort by construction. Superset calls the event logger inside the
    # request, so raising here would turn an audit hiccup into a failed query
    # for the user. A failure is logged loudly and the query proceeds — the
    # alternative, refusing queries when the audit store is unreachable, is a
    # decision for whoever owns the compliance requirement, not a default.
    from superset.utils.log import DBEventLogger

    class PlatformAuditEventLogger(DBEventLogger):
        """Superset's own logger, plus an append to the platform audit store."""

        def log(self, user_id, action, *args, **kwargs):
            # Superset's record is kept as well as ours: it carries detail this
            # does not, and losing it would make Superset harder to debug.
            super().log(user_id, action, *args, **kwargs)

            # One Superset event is one record here; `records` only holds more
            # for bulk client logging, which is never a query or an export.
            records = kwargs.get("records") or [{}]
            record = records[0] if isinstance(records[0], dict) else {}
            if action == "ChartDataRestApi.data" and not (
                record.get("result_format") or record.get("format")
            ):
                fmt = requested_result_format()
                if fmt:
                    record = {**record, "result_format": fmt}
            mapped = classify_audit_event(action, record)
            if mapped is None:
                return
            try:
                self._append_platform_audit(mapped, record, kwargs)
            except Exception as exc:  # noqa: BLE001
                log_audit_write_failure(mapped, exc)

        def _lookup_export_sql(self, client_id, user):
            """The SQL behind an SQL Lab export, which the request does not carry.

            Only a query the caller ran themselves. `client_id` is supplied by
            the caller, and Superset's export checks access to the database, not
            who owns the query, so a forged id naming another tenant's query
            would otherwise copy that tenant's SQL into this tenant's audit row.
            Returns None when there is no such query *of theirs*, or when the
            lookup fails or runs past its time limit (#813); the caller records
            that nothing was withheld silently.

            Runs on its own short connection, not Superset's request session: a
            time limit set on that session would apply to the rest of the
            request, and a timeout would leave the session unusable.
            """
            uid = getattr(user, "id", None)
            if not client_id or uid is None:
                return None
            from sqlalchemy import text as _text
            from superset import db as _db

            try:
                with _db.engine.connect() as conn, conn.begin():
                    if conn.dialect.name == "postgresql":
                        # LOCAL: ends with this transaction, so the pooled
                        # connection goes back without the limit.
                        conn.execute(_text("SET LOCAL statement_timeout = '2s'"))
                    row = conn.execute(
                        _text(
                            "SELECT sql FROM query"
                            " WHERE client_id = :client_id AND user_id = :user_id"
                            " LIMIT 1"
                        ),
                        {"client_id": client_id, "user_id": uid},
                    ).first()
            except Exception:  # noqa: BLE001
                logger.warning("export SQL lookup failed or timed out; SQL withheld")
                return None
            return None if row is None else (row.sql or "")

        def build_audit_payload(self, action, record, kwargs, user):
            """The `metadata` of one audit row. No database access of its own."""
            return build_reporting_audit_payload(
                action, record, kwargs, user, lookup_sql_fn=self._lookup_export_sql
            )

        def _append_platform_audit(self, action, record, kwargs):
            from sqlalchemy import text as _text
            from superset import db as _db
            from superset.models.core import Database

            tenant_id = _tenant_from_user_roles()
            if not tenant_id:
                # No tenant means the session could not see any data anyway;
                # there is no tenant to attribute the record to.
                return

            # The same resolver as the tenant above and the own-rows narrowing, so
            # the three can never come from different users in one request. Not
            # `current_user`, which is unauthenticated while SQL Lab runs a query.
            user = _session_user()
            actor = audit_actor(user)
            payload = self.build_audit_payload(action, record, kwargs, user)

            database = (
                _db.session.query(Database)
                .filter_by(database_name=os.environ.get(
                    "SUPERSET_REPORTING_DB_NAME", "OpenWind Platform"))
                .one_or_none()
            )
            if database is None:
                return
            # The readable name beside the id (#812), only when the id is this
            # database's: never a guess about another one.
            if payload.get("database_id") == database.id:
                payload["database_name"] = database.database_name
            with database.get_sqla_engine() as engine:
                with engine.begin() as conn:
                    conn.execute(
                        _text(
                            "SELECT public.record_reporting_audit"
                            "(:tenant, :actor, :action, CAST(:meta AS jsonb))"
                        ),
                        {
                            "tenant": tenant_id,
                            "actor": actor,
                            "action": action,
                            "meta": json.dumps(payload),
                        },
                    )

    EVENT_LOGGER = PlatformAuditEventLogger()


# ── Erasure of a user's or a tenant's personal data (#728) ───────────────────
#
# Superset keeps its own database, which the platform's erasure never reaches:
# a user erased from OpenWind kept their queries, saved queries, activity log,
# name and an active account here. This erases them, as decided in
# docs/specs/superset-gdpr-erasure.md (§I "What erase does in Superset").
#
# Users are matched only by their subject and tenant roles, never by a name: a
# username or email can collide, a role set at login from verified claims
# cannot. Admin and the service account are never erased.
#
# Each `ab_user` reference is classified once below. ERASURE_HANDLED is what
# erase removes; ERASURE_EXEMPT is what it keeps and why. The coverage test
# fails if Superset grows a reference that is in neither.

ERASURE_OWNED = (  # the user's own data: deleted
    ("tab_state", "user_id"),  # first: it points at query and saved_query
    ("query", "user_id"),
    ("saved_query", "user_id"),
    ("logs", "user_id"),
    ("favstar", "user_id"),
    ("user_attribute", "user_id"),
    ("user_favorite_tag", "user_id"),
    ("tasks", "user_id"),
    ("database_user_oauth2_tokens", "user_id"),
)
ERASURE_LINKS = (  # the user's links to shared objects: deleted, the objects stay
    ("ab_user_group", "user_id"),
    ("dashboard_user", "user_id"),
    ("slice_user", "user_id"),
    ("sqlatable_user", "user_id"),
    ("report_schedule_user", "user_id"),
    ("task_subscribers", "user_id"),
    ("ab_user_role", "user_id"),  # last: matching reads it until the end
)
ERASURE_HANDLED = {
    **{f"{t}.{c}": "delete" for t, c in ERASURE_OWNED + ERASURE_LINKS},
    # Only the user's cached filter state and Explore form data; shared
    # permalinks (other resources) are kept so links others hold keep working.
    "key_value.created_by_fk": "delete (superset_metastore_cache rows only)",
    "key_value.changed_by_fk": "delete (superset_metastore_cache rows only)",
}
# Author pointers (`created_by_fk`, `changed_by_fk`, `last_saved_by_fk`) on
# shared objects are kept: they point at the anonymised row, so name no one.
ERASURE_EXEMPT_COLUMNS = {
    "created_by_fk": "author pointer to the anonymised user",
    "changed_by_fk": "author pointer to the anonymised user",
    "last_saved_by_fk": "author pointer to the anonymised user",
}
ERASURE_PROTECTED_ROLES = ("Admin", "ReportingServiceAccount")
ERASURE_CALLER_ROLE = "ReportingServiceAccount"
_ERASURE_BATCH = 5000
_ERASURE_BUDGET_SECONDS = 20
def parse_erasure_rate_limit(raw_val):
    """Parse SUPERSET_ERASURE_RATE_LIMIT; only explicit off keywords disable limiting."""
    if isinstance(raw_val, str) and raw_val.strip().lower() in (
        "off",
        "none",
        "disable",
        "disabled",
    ):
        logger.warning(
            "SUPERSET_ERASURE_RATE_LIMIT is %r: erasure rate limiting is disabled (off)",
            raw_val,
        )
        return 0
    try:
        if isinstance(raw_val, bool):
            raise TypeError("boolean is not a valid rate limit")
        parsed = int(raw_val)
        if parsed <= 0:
            logger.warning(
                "SUPERSET_ERASURE_RATE_LIMIT %r is <= 0; defaulting to 10 (use 'off' to disable)",
                raw_val,
            )
            return 10
        return parsed
    except (ValueError, TypeError):
        logger.warning(
            "Invalid SUPERSET_ERASURE_RATE_LIMIT %r; defaulting to 10", raw_val
        )
        return 10


def parse_erasure_rate_window_seconds(raw_val):
    """Parse SUPERSET_ERASURE_RATE_WINDOW_SECONDS, clamping values <= 0 to 1."""
    try:
        if isinstance(raw_val, bool):
            raise TypeError("boolean is not a valid window")
        parsed = int(raw_val)
        if parsed <= 0:
            logger.warning(
                "SUPERSET_ERASURE_RATE_WINDOW_SECONDS %r is <= 0; clamped to 1", raw_val
            )
            return 1
        return parsed
    except (ValueError, TypeError):
        logger.warning(
            "Invalid SUPERSET_ERASURE_RATE_WINDOW_SECONDS %r; defaulting to 60", raw_val
        )
        return 60


ERASURE_RATE_LIMIT = parse_erasure_rate_limit(
    os.environ.get("SUPERSET_ERASURE_RATE_LIMIT", "10")
)
ERASURE_RATE_WINDOW_SECONDS = parse_erasure_rate_window_seconds(
    os.environ.get("SUPERSET_ERASURE_RATE_WINDOW_SECONDS", "60")
)


def _erasure_targets(conn, tenant_id, subject):
    """The Superset users to erase, and how many were held back.

    Returns `(ids, held)`. A whole-tenant erase takes every holder of the tenant
    role and holds nobody back. A per-user erase takes the subject's account
    when it holds this tenant's role, or no tenant role at all (a login that
    resolved to no tenant: it belongs to no other tenant, and the platform
    deletes the person's login with the erasure). An account of the subject now
    bound to another tenant only is not erased, since that would remove the
    person's records there; it is counted in `held` so the erasure is not
    reported as complete in silence.
    """
    from sqlalchemy import text as _text

    tenant_role = f"tenant:{tenant_id}"
    held = []
    if subject is None:
        ids = [
            row[0]
            for row in conn.execute(
                _text(
                    "SELECT ur.user_id FROM ab_user_role ur JOIN ab_role r ON r.id = ur.role_id"
                    " WHERE r.name = :tenant_role"
                ),
                {"tenant_role": tenant_role},
            )
        ]
    else:
        # `owsub:` is on every login since #799; `owuser:` carries the same
        # subject for non-staff who have not logged in since.
        rows = conn.execute(
            _text(
                "WITH subject_users AS ("
                "  SELECT DISTINCT ur.user_id FROM ab_user_role ur"
                "  JOIN ab_role r ON r.id = ur.role_id WHERE r.name IN (:owsub, :owuser))"
                " SELECT s.user_id,"
                "  bool_or(r.name = :tenant_role) AS in_tenant,"
                "  bool_or(r.name LIKE 'tenant:%') AS any_tenant"
                " FROM subject_users s"
                " JOIN ab_user_role ur ON ur.user_id = s.user_id"
                " JOIN ab_role r ON r.id = ur.role_id"
                " GROUP BY s.user_id"
            ),
            {
                "owsub": f"owsub:{subject}",
                "owuser": f"owuser:{subject}",
                "tenant_role": tenant_role,
            },
        ).all()
        ids = [uid for uid, in_tenant, any_tenant in rows if in_tenant or not any_tenant]
        held = [uid for uid, in_tenant, any_tenant in rows if not in_tenant and any_tenant]
    if not ids and not held:
        return [], 0
    protected = {
        row[0]
        for row in conn.execute(
            _text(
                "SELECT ur.user_id FROM ab_user_role ur JOIN ab_role r ON r.id = ur.role_id"
                " WHERE ur.user_id = ANY(:ids) AND r.name = ANY(:protected)"
            ),
            {"ids": ids + held, "protected": list(ERASURE_PROTECTED_ROLES)},
        )
    }
    return sorted(set(ids) - protected), len(set(held) - protected)


def erase_superset_data(engine, tenant_id, subject=None, *, budget_seconds=None, batch=None):
    """Erase one user (`subject`) or every user of a tenant from Superset's database.

    Bounded work per call: rows are deleted in batches, each committed, until the
    time budget is spent; the result then says `more` and the caller calls again.
    The user rows are anonymised and blocked only by the call that finishes, so
    an interrupted erasure is always picked up again by the same match. A second
    run after a finished one matches nobody and succeeds. Counts only, no names.
    """
    import time as _time

    from sqlalchemy import text as _text

    if not _TENANT_ID_RE.match(tenant_id or ""):
        raise ValueError("tenant id is not a uuid")
    if subject is not None and not (isinstance(subject, str) and _PRINCIPAL_ID_RE.match(subject)):
        raise ValueError("subject is not a valid principal id")
    budget = _ERASURE_BUDGET_SECONDS if budget_seconds is None else budget_seconds
    size = _ERASURE_BATCH if batch is None else batch
    started = _time.monotonic()
    deleted = 0

    with engine.connect() as conn:
        ids, held = _erasure_targets(conn, tenant_id, subject)
        if not ids:
            if held:
                logger.warning(
                    "superset erasure: tenant=%s held=%d (account bound to another tenant)",
                    tenant_id, held,
                )
            return {"matchedUsers": 0, "heldUsers": held, "deletedRows": 0, "more": False}

        steps = [
            (t, f"{c} = ANY(:ids)") for t, c in ERASURE_OWNED + ERASURE_LINKS[:-1]
        ] + [(
            "key_value",
            "resource = 'superset_metastore_cache'"
            " AND (created_by_fk = ANY(:ids) OR changed_by_fk = ANY(:ids))",
        )]
        worked = False
        for table, where in steps:
            while True:
                # Checked only once a batch has deleted something, so every call
                # makes progress however small the budget (a call restarts at the
                # first table, and finding an emptied table is not progress).
                if worked and _time.monotonic() - started > budget:
                    return {"matchedUsers": len(ids), "heldUsers": held,
                            "deletedRows": deleted, "more": True}
                with conn.begin():
                    conn.execute(_text("SET LOCAL statement_timeout = '10s'"))
                    n = conn.execute(
                        _text(
                            f"DELETE FROM {table} WHERE ctid IN"  # noqa: S608 (names are constants above)
                            f" (SELECT ctid FROM {table} WHERE {where} LIMIT :n)"
                        ),
                        {"ids": ids, "n": size},
                    ).rowcount
                deleted += n
                worked = worked or n > 0
                if n < size:
                    break

        # Finishing call: the per-user roles, the links, then the user rows.
        with conn.begin():
            conn.execute(_text("SET LOCAL statement_timeout = '10s'"))
            role_names = [
                row[0]
                for row in conn.execute(
                    _text(
                        "SELECT DISTINCT r.name FROM ab_role r JOIN ab_user_role ur"
                        " ON ur.role_id = r.id WHERE ur.user_id = ANY(:ids)"
                        " AND (r.name LIKE 'owsub:%' OR r.name LIKE 'owuser:%'"
                        "      OR (:whole_tenant AND r.name = :tenant_role))"
                    ),
                    {
                        "ids": ids,
                        "whole_tenant": subject is None,
                        "tenant_role": f"tenant:{tenant_id}",
                    },
                )
            ]
            deleted += conn.execute(
                _text("DELETE FROM ab_user_role WHERE user_id = ANY(:ids)"), {"ids": ids}
            ).rowcount
            if role_names:
                # Only roles nobody outside this erasure still holds: a per-subject
                # role is one user's, but a tenant role can still be held by a
                # protected account. rls_filter_roles has a NO ACTION key to
                # ab_role, so its rows for those roles go first.
                unheld = (
                    "SELECT id FROM ab_role WHERE name = ANY(:names) AND NOT EXISTS"
                    " (SELECT 1 FROM ab_user_role ur WHERE ur.role_id = ab_role.id)"
                )
                conn.execute(
                    _text(f"DELETE FROM rls_filter_roles WHERE role_id IN ({unheld})"),
                    {"names": role_names},
                )
                conn.execute(
                    _text(f"DELETE FROM ab_role WHERE id IN ({unheld})"),
                    {"names": role_names},
                )
            # Unique placeholders: username and email are both unique here.
            conn.execute(
                _text(
                    "UPDATE ab_user SET username = 'erased-' || id,"
                    " email = 'erased-' || id || '@erased.invalid',"
                    " first_name = 'erased', last_name = '-', password = NULL,"
                    " active = false, changed_on = now()"
                    " WHERE id = ANY(:ids)"
                ),
                {"ids": ids},
            )
    (logger.warning if held else logger.info)(
        "superset erasure: tenant=%s subject=%s users=%d held=%d rows=%d",
        tenant_id, "yes" if subject else "whole-tenant", len(ids), held, deleted,
    )
    return {"matchedUsers": len(ids), "heldUsers": held, "deletedRows": deleted, "more": False}


def flush_superset_cache(redis_url=None):
    """Remove every key under Superset's two cache prefixes, in its own Redis db only.

    The keys are opaque hashes, not namespaced by user or tenant, so an erasure
    clears every tenant's cached results; the cost is a re-query.
    """
    import redis as _redis

    client = _redis.Redis.from_url(redis_url or _REDIS_URL)
    removed = 0
    for prefix in ("superset_", "superset_data_"):
        batch = []
        for key in client.scan_iter(match=f"{prefix}*", count=1000):
            batch.append(key)
            if len(batch) >= 1000:
                removed += client.unlink(*batch)
                batch = []
        if batch:
            removed += client.unlink(*batch)
    return removed


_erasure_redis_client = None
_last_fail_open_warning = 0.0


_ERASURE_RATE_LIMIT_LUA = """
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_start = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local window_seconds = tonumber(ARGV[4])
local member = ARGV[5]
local ttl = tonumber(ARGV[6])

redis.call('ZREMRANGEBYSCORE', key, 0, window_start)
local count = redis.call('ZCARD', key)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldest_ts = now
if oldest and #oldest >= 2 then
    oldest_ts = tonumber(oldest[2])
end
local reset_at = math.floor(oldest_ts + window_seconds)

if count < limit then
    redis.call('ZADD', key, now, member)
    redis.call('EXPIRE', key, ttl)
    local remaining = limit - count - 1
    return {1, remaining, reset_at}
else
    return {0, 0, reset_at}
end
"""


def _get_erasure_redis_client():
    global _erasure_redis_client
    if _erasure_redis_client is None:
        import redis as _redis

        _erasure_redis_client = _redis.Redis.from_url(_REDIS_URL, socket_timeout=1.0)
    return _erasure_redis_client


def _log_fail_open_warning(exc):
    global _last_fail_open_warning
    import time

    now = time.time()
    if now - _last_fail_open_warning >= 60.0:
        _last_fail_open_warning = now
        logger.warning(
            "superset erasure rate limit check failed (failing open): %s: %s",
            type(exc).__name__,
            exc,
        )


def check_erasure_rate_limit(
    redis_client=None,
    caller_id="service_account",
    limit=None,
    window_seconds=None,
):
    """Sliding-window rate limiter for erasure endpoints (#1081, ADR-019 criterion 18).

    Uses a Redis sorted set under `rl:erasure:<caller_id>` outside Superset's cache
    prefixes (`superset_*`), ensuring cache flushes never clear rate-limit state.
    Only allowed requests are recorded; rejected requests do not consume window quota.
    Fails open if Redis is down or times out so a Redis glitch never halts GDPR erasures.
    Returns (allowed: bool, remaining: int | None, reset_at: int | None).
    """
    import time

    limit = ERASURE_RATE_LIMIT if limit is None else limit
    window_seconds = (
        ERASURE_RATE_WINDOW_SECONDS if window_seconds is None else window_seconds
    )

    if limit <= 0:
        return True, None, None

    now = time.time()

    try:
        import re
        import uuid

        safe_caller_id = (
            re.sub(r"[^a-zA-Z0-9_.-]", "_", str(caller_id))[:64] or "service_account"
        )

        if redis_client is None:
            redis_client = _get_erasure_redis_client()

        window_start = now - window_seconds
        key = f"rl:erasure:{safe_caller_id}"
        member = f"{now:.6f}:{time.time_ns()}:{uuid.uuid4().hex[:8]}"

        res = redis_client.eval(
            _ERASURE_RATE_LIMIT_LUA,
            1,
            key,
            str(now),
            str(window_start),
            str(limit),
            str(window_seconds),
            member,
            str(window_seconds * 2),
        )
        return bool(res[0]), int(res[1]), int(res[2])
    except Exception as exc:  # noqa: BLE001
        _log_fail_open_warning(exc)
        return True, None, None


def _erasure_blueprint():
    """POST /openwind/erasure/{user,tenant,cache} and GET /status, for the service account only.

    The caller logs in as the service account and sends its access token plus
    a CSRF token and session cookie, as `superset-client.ts` already does. The
    role is checked, not the username: this container is not told the service
    account's name. Any other caller, Admin included, gets 403.
    """
    from flask import Blueprint, jsonify, request

    bp = Blueprint("openwind_erasure", __name__, url_prefix="/openwind/erasure")

    def _caller_may_erase():
        from flask_jwt_extended import current_user, verify_jwt_in_request

        try:
            verify_jwt_in_request()
        except Exception:  # noqa: BLE001
            return None
        user = current_user
        if user is None or not getattr(user, "is_active", False):
            return None
        return any(r.name == ERASURE_CALLER_ROLE for r in user.roles)

    def _check_rate_limit(route_path):
        import time
        from flask_jwt_extended import current_user

        caller_id = getattr(current_user, "username", None) or str(
            getattr(current_user, "id", "service_account")
        )
        allowed, remaining, reset_at = check_erasure_rate_limit(caller_id=caller_id)
        if not allowed:
            retry_after = max(1, (reset_at or int(time.time() + 60)) - int(time.time()))
            logger.warning(
                "superset erasure rate limit exceeded: caller=%s route=%s retry_after=%d",
                caller_id,
                route_path,
                retry_after,
            )
            resp = jsonify({"message": "too many requests"})
            resp.status_code = 429
            resp.headers["Retry-After"] = str(retry_after)
            resp.headers["X-RateLimit-Limit"] = str(ERASURE_RATE_LIMIT)
            resp.headers["X-RateLimit-Remaining"] = "0"
            if reset_at is not None:
                resp.headers["X-RateLimit-Reset"] = str(reset_at)
            return resp, None, None
        return None, remaining, reset_at

    def _run(subject_required):
        allowed = _caller_may_erase()
        if allowed is None:
            return jsonify({"message": "unauthorized"}), 401
        if not allowed:
            return jsonify({"message": "forbidden"}), 403

        err_resp, remaining, reset_at = _check_rate_limit(request.path)
        if err_resp is not None:
            return err_resp

        body = request.get_json(silent=True) or {}
        tenant_id = str(body.get("tenantId") or "")
        subject = body.get("subject") if subject_required else None
        if subject_required and not (isinstance(subject, str) and subject):
            return jsonify({"message": "subject is required"}), 400
        from superset import db as _db

        try:
            result = erase_superset_data(_db.engine, tenant_id, subject)
        except ValueError as err:
            return jsonify({"message": str(err)}), 400
        except Exception as exc:  # noqa: BLE001
            # The tenant id and whether a subject was named, never the subject id, and the
            # exception's type only: its text carries the bound `owsub:<subject>` parameter.
            # The caller retries; the operator needs to know which erasure is failing.
            log_error_type(
                "superset erasure failed: tenant=%s subject=%s",
                exc,
                tenant_id,
                "yes" if subject else "whole-tenant",
            )
            return jsonify({"message": "erasure failed"}), 500
        # Flushed once, by the finishing call, and only when someone was erased:
        # the flush clears every tenant's cached results.
        done = result["matchedUsers"] and not result["more"]
        result["cacheKeysRemoved"] = flush_superset_cache() if done else 0
        resp = jsonify(result)
        if remaining is not None and reset_at is not None:
            resp.headers["X-RateLimit-Limit"] = str(ERASURE_RATE_LIMIT)
            resp.headers["X-RateLimit-Remaining"] = str(remaining)
            resp.headers["X-RateLimit-Reset"] = str(reset_at)
        return resp, 200

    @bp.route("/user", methods=["POST"])
    def erase_user():
        return _run(subject_required=True)

    @bp.route("/tenant", methods=["POST"])
    def erase_tenant():
        return _run(subject_required=False)

    @bp.route("/cache", methods=["POST"])
    def erase_cache():
        allowed = _caller_may_erase()
        if allowed is None:
            return jsonify({"message": "unauthorized"}), 401
        if not allowed:
            return jsonify({"message": "forbidden"}), 403

        err_resp, remaining, reset_at = _check_rate_limit(request.path)
        if err_resp is not None:
            return err_resp

        resp = jsonify({"cacheKeysRemoved": flush_superset_cache()})
        if remaining is not None and reset_at is not None:
            resp.headers["X-RateLimit-Limit"] = str(ERASURE_RATE_LIMIT)
            resp.headers["X-RateLimit-Remaining"] = str(remaining)
            resp.headers["X-RateLimit-Reset"] = str(reset_at)
        return resp, 200


    @bp.route("/status", methods=["GET"])
    def erasure_status():
        """What the worker's self-check compares with its own configuration (#1137).

        Superset is the source of truth for "Stage 2 is on": it decides from
        its own SUPERSET_OAUTH_CLIENT_ID. Booleans and a version string only,
        no data, and the same service-account-only check as the erase routes.
        """
        allowed = _caller_may_erase()
        if allowed is None:
            return jsonify({"message": "unauthorized"}), 401
        if not allowed:
            return jsonify({"message": "forbidden"}), 403
        try:
            from importlib.metadata import version as _version

            superset_version = _version("apache-superset")
        except Exception:  # noqa: BLE001
            superset_version = "unknown"
        return jsonify({
            "stage2": bool(_OAUTH_CLIENT_ID),
            "erasure": True,
            "owsubMarker": True,
            "version": superset_version,
        }), 200

    return bp


def _register_erasure_command(app):
    """`superset openwind-erase --tenant <uuid> [--subject <id>]`: the operator
    fallback for a job that keeps failing. Runs until finished."""
    import click

    @app.cli.command("openwind-erase")
    @click.option("--tenant", "tenant_id", required=True)
    @click.option("--subject", default=None)
    def openwind_erase(tenant_id, subject):
        from superset import db as _db

        total = {"matchedUsers": 0, "heldUsers": 0, "deletedRows": 0}
        while True:
            result = erase_superset_data(_db.engine, tenant_id, subject)
            total["matchedUsers"] = max(total["matchedUsers"], result["matchedUsers"])
            total["heldUsers"] = max(total["heldUsers"], result["heldUsers"])
            total["deletedRows"] += result["deletedRows"]
            if not result["more"]:
                break
        total["cacheKeysRemoved"] = flush_superset_cache()
        click.echo(json.dumps(total))


def FLASK_APP_MUTATOR(app):  # noqa: N802  (name fixed by Superset's config contract)
    app.register_blueprint(_erasure_blueprint())
    _register_erasure_command(app)
