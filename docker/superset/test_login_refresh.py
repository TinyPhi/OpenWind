"""Login refreshes an existing account's name and email (#728, spec F8, R9, T15).

Flask-AppBuilder copies the name and email from the claims only when it creates
the account, so a correction made in Zitadel never reached Superset. These
check that a login now applies it, that a missing claim never blanks a field,
and that an email already held by another account is not taken.

No database needed; runs in the Superset image:

    python -m unittest test_login_refresh
"""

import importlib
import importlib.util
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent


def load_config():
    saved = {k: os.environ.get(k) for k in (
        "SUPERSET_SECRET_KEY", "SUPERSET_GUEST_TOKEN_SECRET", "DATABASE_URL",
        "REDIS_URL", "SUPERSET_OAUTH_CLIENT_ID", "REPORTING_BINDING_SECRET")}
    os.environ.update({
        "REPORTING_BINDING_SECRET": "z" * 32,
        "SUPERSET_SECRET_KEY": "x",
        "SUPERSET_GUEST_TOKEN_SECRET": "y",
        "DATABASE_URL": "postgresql://u:p@localhost/db",
        "REDIS_URL": "redis://localhost:6379/0",
        # The login code is part of the Stage 2 block.
        "SUPERSET_OAUTH_CLIENT_ID": "test-client",
    })
    importlib.import_module("superset.config")
    sys.modules.pop("superset_config", None)
    sys.path.insert(0, str(HERE))
    try:
        return importlib.import_module("superset_config"), saved
    finally:
        sys.path.remove(str(HERE))


def restore(saved):
    sys.modules.pop("superset_config", None)
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def account(uid=7, first="Old", last="Name", email="old@example.test"):
    return types.SimpleNamespace(id=uid, first_name=first, last_name=last, email=email, roles=[])


def claims(**overrides):
    info = {"first_name": "New", "last_name": "Person", "email": "new@example.test"}
    info.update(overrides)
    return info


@unittest.skipUnless(importlib.util.find_spec("flask") is not None, "needs Flask (runs in the image)")
class LoginRefresh(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config, cls._saved = load_config()
        cls.manager = cls.config.CUSTOM_SECURITY_MANAGER

    @classmethod
    def tearDownClass(cls):
        restore(cls._saved)

    def refresh(self, user, info, holder=None, db=None):
        """_refresh_profile on `user`; `holder` is who find_user(email=) returns."""
        fake = mock.Mock()
        fake.find_user.return_value = holder
        with mock.patch("superset.db", db or mock.MagicMock()):
            self.manager._refresh_profile(fake, user, info)
        return fake

    def test_a_corrected_name_and_email_reach_the_account(self):
        user = account()
        self.refresh(user, claims())
        self.assertEqual((user.first_name, user.last_name, user.email),
                         ("New", "Person", "new@example.test"))

    def test_a_missing_or_empty_claim_never_blanks_a_field(self):
        for info in ({}, {"first_name": "", "last_name": "  ", "email": None}):
            with self.subTest(info=info):
                user = account()
                self.refresh(user, info)
                self.assertEqual((user.first_name, user.last_name, user.email),
                                 ("Old", "Name", "old@example.test"))

    def test_an_email_held_by_another_account_is_not_taken(self):
        user = account(uid=7)
        with self.assertLogs(self.config.logger, "WARNING") as logs:
            self.refresh(user, claims(), holder=account(uid=9, email="new@example.test"))
        self.assertEqual(user.email, "old@example.test")
        self.assertEqual(user.first_name, "New", "the name is still refreshed")
        # Ids only: neither address is written to the log.
        self.assertNotIn("example.test", logs.output[0])
        self.assertIn("9", logs.output[0])

    def test_an_unchanged_email_is_not_looked_up(self):
        user = account(email="new@example.test")
        fake = self.refresh(user, claims())
        fake.find_user.assert_not_called()

    def test_an_email_taken_after_the_lookup_does_not_fail_the_login(self):
        # Two logins race for the same new address: both lookups see it free,
        # the other one commits first. A real session (SQLite in memory, unique
        # email) shows only the email write is undone: the name stays
        # refreshed, the old email comes back, and the final commit succeeds.
        from sqlalchemy import Column, Integer, String, create_engine, event
        from sqlalchemy.orm import Session, declarative_base

        Base = declarative_base()

        class Account(Base):
            __tablename__ = "ab_user"
            id = Column(Integer, primary_key=True)
            first_name = Column(String)
            last_name = Column(String)
            email = Column(String, unique=True)

        engine = create_engine("sqlite://")

        # pysqlite's own transaction handling breaks SAVEPOINT; this is
        # SQLAlchemy's documented fix, so the savepoint behaves as on Postgres.
        @event.listens_for(engine, "connect")
        def _connect(dbapi_connection, _record):
            dbapi_connection.isolation_level = None

        @event.listens_for(engine, "begin")
        def _begin(conn):
            conn.exec_driver_sql("BEGIN")

        Base.metadata.create_all(engine)
        session = Session(engine)
        session.add_all([
            Account(id=7, first_name="Old", last_name="Name", email="old@example.test"),
            Account(id=9, first_name="Other", last_name="Person", email="new@example.test"),
        ])
        session.commit()
        user = session.get(Account, 7)

        with self.assertLogs(self.config.logger, "WARNING") as logs:
            # holder=None: the lookup ran before the other login committed.
            self.refresh(user, claims(), holder=None,
                         db=types.SimpleNamespace(session=session))
        session.commit()

        session.expire_all()
        saved = session.get(Account, 7)
        self.assertEqual((saved.first_name, saved.last_name, saved.email),
                         ("New", "Person", "old@example.test"))
        self.assertNotIn("example.test", logs.output[0])
        self.assertIn("7", logs.output[0])

    def test_every_login_applies_the_refresh(self):
        # auth_user_oauth calls the refresh on the account Flask-AppBuilder
        # returns, before the roles are rebuilt and the session committed.
        user = account()
        sm = self.manager.__new__(self.manager)  # no app needed for this path
        sm.find_user = mock.Mock(return_value=None)
        sm._tenant_for_org = mock.Mock(return_value=None)
        base = self.manager.__mro__[1]
        with mock.patch.object(base, "auth_user_oauth", mock.Mock(return_value=user)), \
                mock.patch("superset.db", mock.MagicMock()):
            self.assertIs(sm.auth_user_oauth(claims(subject_id="", role_keys=[])), user)
        self.assertEqual((user.first_name, user.email), ("New", "new@example.test"))


def zitadel_info(config, body, status=200):
    """oauth_user_info as Superset calls it, with Zitadel's userinfo reply stubbed."""
    reply = mock.Mock(status_code=status)
    reply.json.return_value = body
    fake = mock.Mock()
    fake.appbuilder.sm.oauth_remotes = {"zitadel": mock.Mock(get=mock.Mock(return_value=reply))}
    return config.CUSTOM_SECURITY_MANAGER.oauth_user_info(fake, "zitadel")


@unittest.skipUnless(importlib.util.find_spec("flask") is not None, "needs Flask (runs in the image)")
class VerifiedEmailOnly(unittest.TestCase):
    """#1224: an address Zitadel has not verified is never applied."""

    @classmethod
    def setUpClass(cls):
        cls.config, cls._saved = load_config()

    @classmethod
    def tearDownClass(cls):
        restore(cls._saved)

    def body(self, **extra):
        body = {"sub": "386221886528290819", "preferred_username": "testUser2",
                "email": "someone@example.test"}
        body.update(extra)
        return body

    def test_a_verified_address_is_passed_on(self):
        info = zitadel_info(self.config, self.body(email_verified=True))
        self.assertEqual(info["email"], "someone@example.test")

    def test_an_unverified_missing_or_non_boolean_claim_is_not(self):
        for extra in ({"email_verified": False}, {}, {"email_verified": None},
                      {"email_verified": "true"}, {"email_verified": 1}):
            with self.subTest(extra=extra):
                with self.assertLogs(self.config.logger, "INFO") as logs:
                    info = zitadel_info(self.config, self.body(**extra))
                self.assertEqual(info["email"], "")
                # The subject only: neither the address nor the login name is logged.
                self.assertNotIn("example.test", logs.output[0])
                self.assertNotIn("testUser2", logs.output[0])
                self.assertIn("386221886528290819", logs.output[0])

    def test_the_username_is_the_subject_not_the_login_name(self):
        # #1303: a login name is unique per Zitadel organisation, not across them.
        info = zitadel_info(self.config, self.body(email_verified=True))
        self.assertEqual(info["username"], "386221886528290819")
        self.assertNotIn("testUser2", str(info["username"]))

    def test_two_organisations_with_the_same_login_name_get_different_usernames(self):
        a = zitadel_info(self.config, self.body(email_verified=True, sub="111", preferred_username="admin"))
        b = zitadel_info(self.config, self.body(email_verified=True, sub="222", preferred_username="admin"))
        self.assertNotEqual(a["username"], b["username"])

    def test_no_subject_means_no_username_so_the_login_is_refused(self):
        body = self.body(email_verified=True)
        del body["sub"]
        with self.assertLogs(self.config.logger, "WARNING"):
            self.assertEqual(zitadel_info(self.config, body)["username"], "")

    def test_no_email_claim_is_still_no_email(self):
        body = self.body(email_verified=True)
        del body["email"]
        self.assertEqual(zitadel_info(self.config, body)["email"], "")

    def test_the_first_and_last_name_come_from_the_given_and_family_name_claims(self):
        # #1329 S3: the profile name is the person's own claims, never the login name.
        info = zitadel_info(self.config, self.body(email_verified=True,
                                                   given_name="Asha", family_name="Verma"))
        self.assertEqual((info["first_name"], info["last_name"]), ("Asha", "Verma"))
        self.assertNotIn("testUser2", (info["first_name"], info["last_name"]))

    def test_a_missing_name_claim_is_an_empty_name_not_the_login_name(self):
        for body in (self.body(email_verified=True),
                     self.body(email_verified=True, given_name="Asha")):
            with self.subTest(claims=sorted(body)):
                info = zitadel_info(self.config, body)
                self.assertNotIn("testUser2", (info["first_name"], info["last_name"]))
                self.assertEqual(info["last_name"], "")

    def test_a_new_account_with_an_unverified_address_gets_flask_appbuilders_placeholder(self):
        from flask_appbuilder.security.manager import BaseSecurityManager

        info = zitadel_info(self.config, self.body(email_verified=False))
        sm = mock.Mock()
        sm.find_user.return_value = None
        sm.auth_user_registration = True
        sm.add_user.return_value = types.SimpleNamespace(is_active=True)
        BaseSecurityManager.auth_user_oauth(sm, info)
        # The subject, not the login name: the account is named after the subject (#1303).
        self.assertEqual(sm.add_user.call_args.kwargs["email"], "386221886528290819@email.notfound")

    def test_an_unverified_address_leaves_the_stored_email_alone_at_refresh(self):
        info = zitadel_info(self.config, self.body(email_verified=False))
        user = account()
        fake = mock.Mock()
        fake.find_user.return_value = None
        with mock.patch("superset.db", mock.MagicMock()):
            self.config.CUSTOM_SECURITY_MANAGER._refresh_profile(fake, user, info)
        self.assertEqual(user.email, "old@example.test")
        fake.find_user.assert_not_called()


def marked(uid, username, subject=None, last_login=None, roles=()):
    held = [types.SimpleNamespace(name=f"owsub:{subject}")] if subject else []
    held += [types.SimpleNamespace(name=name) for name in roles]
    return types.SimpleNamespace(id=uid, username=username, roles=held, last_login=last_login)


@unittest.skipUnless(importlib.util.find_spec("flask") is not None, "needs Flask (runs in the image)")
class SubjectMatchedAccount(unittest.TestCase):
    """#1222: the account follows the Zitadel subject, not the login name."""

    SUBJECT = "386221886528290819"

    @classmethod
    def setUpClass(cls):
        cls.config, cls._saved = load_config()
        cls.manager = cls.config.CUSTOM_SECURITY_MANAGER

    @classmethod
    def tearDownClass(cls):
        restore(cls._saved)

    def test_the_accounts_of_a_subject_are_the_users_of_its_marker_role(self):
        sm = self.manager.__new__(self.manager)
        one, two = marked(4, "alice", self.SUBJECT), marked(9, "alicia", self.SUBJECT)
        sm.find_role = mock.Mock(return_value=types.SimpleNamespace(user=[one, two]))
        self.assertEqual(self.manager._accounts_for_subject(sm, self.SUBJECT), [one, two])
        sm.find_role.assert_called_once_with(f"owsub:{self.SUBJECT}")

    def test_a_subject_with_no_marker_role_has_no_accounts(self):
        sm = self.manager.__new__(self.manager)
        sm.find_role = mock.Mock(return_value=None)
        self.assertEqual(self.manager._accounts_for_subject(sm, self.SUBJECT), [])

    def lookup(self, username, holders=(), named=None):
        sm = self.manager.__new__(self.manager)
        sm._accounts_for_subject = mock.Mock(return_value=list(holders))
        sm.find_user = mock.Mock(return_value=named)
        return self.manager._lookup_for_subject(sm, self.SUBJECT, username)

    def test_a_renamed_login_finds_the_account_by_subject_and_renames_it(self):
        old = marked(5, "alice", self.SUBJECT)
        self.assertEqual(self.lookup("alicia", holders=[old]), ("alice", "alicia"))

    def test_an_account_named_after_a_login_name_is_renamed_to_the_subject_at_its_next_login(self):
        # #1303: the username is now the subject; the account is found by its marker.
        old = marked(5, "alice", self.SUBJECT)
        self.assertEqual(self.lookup(self.SUBJECT, holders=[old]), ("alice", self.SUBJECT))

    def test_an_account_already_named_after_the_subject_changes_nothing(self):
        mine = marked(5, self.SUBJECT, self.SUBJECT)
        self.assertEqual(self.lookup(self.SUBJECT, holders=[mine], named=mine), (self.SUBJECT, None))

    def test_a_namesake_in_another_organisation_no_longer_reaches_this_persons_account(self):
        # Before #1303 both logged in as "admin" and the second was handed the first's account.
        second = "999"
        sm = self.manager.__new__(self.manager)
        sm._accounts_for_subject = mock.Mock(return_value=[])
        sm.find_user = mock.Mock(return_value=None)
        # Their username is their own subject; nothing is named that, so they get a new account.
        self.assertEqual(self.manager._lookup_for_subject(sm, second, second), (second, None))
        sm.find_user.assert_called_once_with(username=second)

    def test_an_unchanged_login_name_changes_nothing(self):
        mine = marked(5, "alice", self.SUBJECT)
        self.assertEqual(self.lookup("alice", holders=[mine], named=mine), ("alice", None))

    def test_a_first_login_looks_up_the_name_as_before(self):
        self.assertEqual(self.lookup("alice"), ("alice", None))

    def test_an_account_with_no_marker_is_adopted(self):
        self.assertEqual(self.lookup("alice", named=marked(5, "alice")), ("alice", None))

    def test_an_unmarked_account_with_only_roles_this_login_hands_out_is_adopted(self):
        legacy = marked(5, "alice", roles=["ReportingNoAccess", "ReportingAnalyst",
                                           "tenant:11111111-1111-4111-8111-111111111111",
                                           "owuser:123"])
        self.assertEqual(self.lookup("alice", named=legacy), ("alice", None))

    def test_an_unmarked_account_holding_any_other_role_is_not_adopted(self):
        # The bootstrap admin, or an account made by hand: its roles would be replaced from the claims.
        for role in ("Admin", "Alpha", "Gamma", "SomethingCustom"):
            with self.subTest(role=role):
                local = marked(5, "admin", roles=["ReportingAnalyst", role])
                with self.assertLogs(self.config.logger, "WARNING") as logs:
                    self.assertEqual(self.lookup("admin", named=local), (None, None))
                self.assertIn("5", logs.output[0])
                self.assertNotIn("admin", logs.output[0].replace("login refused", ""))

    def test_an_unmarked_account_is_left_alone_when_the_subject_has_one_of_its_own(self):
        mine = marked(4, "bob", self.SUBJECT)
        local = marked(5, "admin", roles=["Admin"])
        with self.assertLogs(self.config.logger, "WARNING"):
            self.assertEqual(self.lookup("admin", holders=[mine], named=local), ("bob", None))

    def test_a_name_held_by_another_subjects_account_refuses_the_login(self):
        theirs = marked(5, "alice", "999")
        with self.assertLogs(self.config.logger, "WARNING") as logs:
            self.assertEqual(self.lookup("alice", named=theirs), (None, None))
        self.assertIn("5", logs.output[0])
        self.assertIn(self.SUBJECT, logs.output[0])
        self.assertNotIn("alice", logs.output[0])

    def test_a_refusal_wins_even_when_the_subject_has_an_account_of_its_own(self):
        mine = marked(4, "bob", self.SUBJECT)
        theirs = marked(5, "alice", "999")
        self.assertEqual(self.lookup("alice", holders=[mine], named=theirs), (None, None))

    def test_a_new_name_held_by_an_unmarked_account_keeps_the_old_username(self):
        mine = marked(4, "bob", self.SUBJECT)
        with self.assertLogs(self.config.logger, "WARNING") as logs:
            self.assertEqual(self.lookup("alice", holders=[mine], named=marked(5, "alice")),
                             ("bob", None))
        self.assertIn("5", logs.output[0])
        self.assertIn("4", logs.output[0])
        self.assertNotIn("alice", logs.output[0])
        self.assertNotIn("bob", logs.output[0])

    def test_a_duplicate_prefers_the_account_named_like_the_login(self):
        old = marked(4, "alice", self.SUBJECT, last_login=2)
        new = marked(9, "alicia", self.SUBJECT, last_login=1)
        with self.assertLogs(self.config.logger, "WARNING") as logs:
            self.assertEqual(self.lookup("alicia", holders=[old, new], named=new), ("alicia", None))
        self.assertIn("[4, 9]", logs.output[0])

    def test_a_duplicate_with_no_account_named_like_the_login_uses_the_latest_login(self):
        a = marked(4, "alice", self.SUBJECT, last_login=1)
        b = marked(9, "alicia", self.SUBJECT, last_login=5)
        c = marked(11, "al", self.SUBJECT)
        with self.assertLogs(self.config.logger, "WARNING"):
            self.assertEqual(self.lookup("ali", holders=[a, b, c]), ("alicia", "ali"))

    def run_login(self, info, user, **sm_attrs):
        sm = self.manager.__new__(self.manager)
        sm.find_user = mock.Mock(return_value=None)
        sm.find_role = mock.Mock(return_value=types.SimpleNamespace(name="role"))
        sm._tenant_for_org = mock.Mock(return_value=None)
        sm._follow_login_name = mock.Mock()
        for name, value in sm_attrs.items():
            setattr(sm, name, value)
        base = self.manager.__mro__[1]
        parent = mock.Mock(return_value=user)
        with mock.patch.object(base, "auth_user_oauth", parent), mock.patch("superset.db", mock.MagicMock()):
            return sm, parent, sm.auth_user_oauth(info)

    def test_the_parent_login_is_given_the_existing_username_and_the_account_is_then_renamed(self):
        user = account()
        info = claims(subject_id=self.SUBJECT, username="alicia", role_keys=[])
        sm, parent, result = self.run_login(
            info, user, _lookup_for_subject=mock.Mock(return_value=("alice", "alicia")))
        self.assertIs(result, user)
        self.assertEqual(parent.call_args.args[0]["username"], "alice")
        sm._follow_login_name.assert_called_once_with(user, "alicia")

    def test_a_refused_login_never_reaches_the_parent(self):
        info = claims(subject_id=self.SUBJECT, username="alice", role_keys=[])
        sm, parent, result = self.run_login(
            info, account(), _lookup_for_subject=mock.Mock(return_value=(None, None)))
        self.assertIsNone(result)
        parent.assert_not_called()

    def test_a_login_without_a_usable_subject_is_not_matched(self):
        for subject in ("", "bad subject!"):
            with self.subTest(subject=subject):
                info = claims(subject_id=subject, username="alice", role_keys=[])
                lookup = mock.Mock()
                sm, parent, result = self.run_login(info, account(), _lookup_for_subject=lookup)
                lookup.assert_not_called()
                self.assertIsNotNone(result)

    def test_a_login_name_taken_during_the_login_does_not_fail_it(self):
        from sqlalchemy import Column, Integer, String, create_engine, event
        from sqlalchemy.orm import Session, declarative_base

        Base = declarative_base()

        class Account(Base):
            __tablename__ = "ab_user"
            id = Column(Integer, primary_key=True)
            username = Column(String, unique=True)
            first_name = Column(String)

        engine = create_engine("sqlite://")

        @event.listens_for(engine, "connect")
        def _connect(dbapi_connection, _record):
            dbapi_connection.isolation_level = None

        @event.listens_for(engine, "begin")
        def _begin(conn):
            conn.exec_driver_sql("BEGIN")

        Base.metadata.create_all(engine)
        session = Session(engine)
        session.add_all([Account(id=7, username="alice", first_name="Old"),
                         Account(id=9, username="alicia", first_name="Other")])
        session.commit()
        user = session.get(Account, 7)

        sm = self.manager.__new__(self.manager)
        with self.assertLogs(self.config.logger, "WARNING") as logs, \
                mock.patch("superset.db", types.SimpleNamespace(session=session)):
            sm._follow_login_name(user, "alicia")
            user.first_name = "Refreshed"
        session.commit()
        session.expire_all()
        saved = session.get(Account, 7)
        self.assertEqual((saved.username, saved.first_name), ("alice", "Refreshed"))
        self.assertNotIn("alic", logs.output[0])
        self.assertIn("7", logs.output[0])

    def test_the_placeholder_email_follows_the_rename(self):
        # Flask-AppBuilder's placeholder carries the username and email is unique: a stale one would
        # block whoever is given the old login name next.
        for stored, expected in (("Alice@email.notfound", "alicia@email.notfound"),
                                 ("alice@example.test", "alice@example.test")):
            with self.subTest(stored=stored):
                user = types.SimpleNamespace(id=7, username="alice", email=stored)
                sm = self.manager.__new__(self.manager)
                with mock.patch("superset.db", types.SimpleNamespace(session=mock.MagicMock())):
                    sm._follow_login_name(user, "alicia")
                self.assertEqual((user.username, user.email), ("alicia", expected))

    def test_a_free_login_name_is_applied(self):
        user = types.SimpleNamespace(id=7, username="alice")
        sm = self.manager.__new__(self.manager)
        session = mock.MagicMock()
        with mock.patch("superset.db", types.SimpleNamespace(session=session)):
            sm._follow_login_name(user, "alicia")
        self.assertEqual(user.username, "alicia")


if __name__ == "__main__":
    unittest.main()
