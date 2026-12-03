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


if __name__ == "__main__":
    unittest.main()
