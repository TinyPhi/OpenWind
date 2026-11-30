"""Who may call the erasure endpoints (#728, spec T17, R8).

Only an active caller holding ReportingServiceAccount, matched by role and never
by username. No token is 401; Admin, an analyst or an inactive account is
refused. The erase itself is stubbed here (see test_erasure_realdb). CSRF is
Superset's app-wide protection and was checked over real HTTP (400 without it).

Needs Flask, so it runs inside the Superset image:
    python -m unittest test_erasure_endpoint
"""

import importlib
import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
TENANT = "bbbbbbbb-0002-4000-b000-000000000002"


class Role:
    def __init__(self, name):
        self.name = name


class User:
    def __init__(self, roles, active=True, username="service_account"):
        self.roles = [Role(r) for r in roles]
        self.is_active = active
        self.username = username


@unittest.skipUnless(importlib.util.find_spec("flask") is not None, "needs Flask (runs in the image)")
class ErasureEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        keys = ("SUPERSET_SECRET_KEY", "SUPERSET_GUEST_TOKEN_SECRET", "DATABASE_URL",
                "REDIS_URL", "REPORTING_BINDING_SECRET")
        cls._saved = {k: os.environ.get(k) for k in keys}
        os.environ.update({
            "REPORTING_BINDING_SECRET": "z" * 32,
            "SUPERSET_SECRET_KEY": "x",
            "SUPERSET_GUEST_TOKEN_SECRET": "y",
            "DATABASE_URL": "postgresql://u:p@localhost/db",
            "REDIS_URL": "redis://localhost:6379/0",
        })
        importlib.import_module("superset.config")
        sys.modules.pop("superset_config", None)
        sys.path.insert(0, str(HERE))
        try:
            cls.config = importlib.import_module("superset_config")
        finally:
            sys.path.remove(str(HERE))
        from flask import Flask

        cls.app = Flask(__name__)
        cls.app.register_blueprint(cls.config._erasure_blueprint())

    @classmethod
    def tearDownClass(cls):
        sys.modules.pop("superset_config", None)
        for k, v in cls._saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def setUp(self):
        # Patch check_erasure_rate_limit to allow by default so unrelated tests do not connect to Redis (S4)
        patcher = mock.patch.object(self.config, "check_erasure_rate_limit", return_value=(True, 9, 1060))
        self.addCleanup(patcher.stop)
        patcher.start()

    def call(self, path, caller, body=None, erase_result=None, no_token=False):
        """POST as `caller`; returns (status, json, erase mock, flush mock)."""
        verify = mock.Mock(side_effect=RuntimeError("no token") if no_token else None)
        erase = mock.Mock(return_value=erase_result or {"matchedUsers": 1, "heldUsers": 0, "deletedRows": 9, "more": False})
        flush = mock.Mock(return_value=4)
        with mock.patch("flask_jwt_extended.verify_jwt_in_request", verify), \
                mock.patch("flask_jwt_extended.current_user", caller), \
                mock.patch("superset.db", mock.MagicMock()), \
                mock.patch.object(self.config, "erase_superset_data", erase), \
                mock.patch.object(self.config, "flush_superset_cache", flush):
            res = self.app.test_client().post(path, json=body if body is not None else {})
        return res.status_code, json.loads(res.data), erase, flush

    SERVICE = User(["ReportingServiceAccount"])

    def test_no_token_is_401_and_erases_nothing(self):
        status, _, erase, flush = self.call("/openwind/erasure/user", None, no_token=True)
        self.assertEqual(status, 401)
        erase.assert_not_called()
        flush.assert_not_called()

    def test_admin_is_refused(self):
        status, _, erase, _ = self.call(
            "/openwind/erasure/user", User(["Admin"], username="admin"), {"tenantId": TENANT, "subject": "1"})
        self.assertEqual(status, 403)
        erase.assert_not_called()

    def test_an_analyst_is_refused(self):
        status, _, erase, _ = self.call(
            "/openwind/erasure/tenant", User(["ReportingAnalyst", f"tenant:{TENANT}"]), {"tenantId": TENANT})
        self.assertEqual(status, 403)
        erase.assert_not_called()

    def test_the_service_account_name_alone_is_not_enough(self):
        status, _, erase, _ = self.call(
            "/openwind/erasure/user", User(["ReportingAnalyst"], username="service_account"),
            {"tenantId": TENANT, "subject": "1"})
        self.assertEqual(status, 403)
        erase.assert_not_called()

    def test_an_inactive_service_account_is_refused(self):
        status, _, erase, _ = self.call(
            "/openwind/erasure/user", User(["ReportingServiceAccount"], active=False),
            {"tenantId": TENANT, "subject": "1"})
        self.assertEqual(status, 401)
        erase.assert_not_called()

    def test_the_service_account_erases_a_user_and_gets_counts_only(self):
        status, body, erase, flush = self.call(
            "/openwind/erasure/user", self.SERVICE, {"tenantId": TENANT, "subject": "393014046795759618"})
        self.assertEqual(status, 200)
        self.assertEqual(body, {"matchedUsers": 1, "heldUsers": 0, "deletedRows": 9, "more": False,
                                "cacheKeysRemoved": 4})
        self.assertEqual(erase.call_args.args[1:], (TENANT, "393014046795759618"))
        flush.assert_called_once()

    def test_a_tenant_erase_passes_no_subject(self):
        status, _, erase, _ = self.call("/openwind/erasure/tenant", self.SERVICE, {"tenantId": TENANT})
        self.assertEqual(status, 200)
        self.assertEqual(erase.call_args.args[1:], (TENANT, None))

    def test_a_user_erase_without_a_subject_is_400(self):
        status, _, erase, _ = self.call("/openwind/erasure/user", self.SERVICE, {"tenantId": TENANT})
        self.assertEqual(status, 400)
        erase.assert_not_called()

    def test_a_subject_that_is_not_a_string_is_400(self):
        status, _, erase, _ = self.call(
            "/openwind/erasure/user", self.SERVICE, {"tenantId": TENANT, "subject": ["1", "2"]})
        self.assertEqual(status, 400)
        erase.assert_not_called()

    def test_a_bad_id_is_400(self):
        verify = mock.Mock()
        with mock.patch("flask_jwt_extended.verify_jwt_in_request", verify), \
                mock.patch("flask_jwt_extended.current_user", self.SERVICE), \
                mock.patch("superset.db", mock.MagicMock()):
            res = self.app.test_client().post("/openwind/erasure/user", json={"tenantId": "x", "subject": "1"})
        self.assertEqual(res.status_code, 400)

    def test_a_failing_erase_is_logged_with_the_tenant_and_answers_500(self):
        erase = mock.Mock(side_effect=RuntimeError("database went away"))
        with mock.patch("flask_jwt_extended.verify_jwt_in_request", mock.Mock()), \
                mock.patch("flask_jwt_extended.current_user", self.SERVICE), \
                mock.patch("superset.db", mock.MagicMock()), \
                mock.patch.object(self.config, "erase_superset_data", erase), \
                self.assertLogs(self.config.logger, "ERROR") as logs:
            res = self.app.test_client().post(
                "/openwind/erasure/user", json={"tenantId": TENANT, "subject": "1"})
        self.assertEqual((res.status_code, res.get_json()), (500, {"message": "erasure failed"}))
        self.assertIn(TENANT, logs.output[0])
        self.assertNotIn("database went away", res.get_data(as_text=True))

    def test_no_flush_until_the_erase_is_finished(self):
        _, body, _, flush = self.call(
            "/openwind/erasure/user", self.SERVICE, {"tenantId": TENANT, "subject": "1"},
            erase_result={"matchedUsers": 1, "deletedRows": 5000, "more": True})
        self.assertTrue(body["more"])
        self.assertEqual(body["cacheKeysRemoved"], 0)
        flush.assert_not_called()

    def test_no_flush_when_nobody_matched(self):
        _, body, _, flush = self.call(
            "/openwind/erasure/user", self.SERVICE, {"tenantId": TENANT, "subject": "1"},
            erase_result={"matchedUsers": 0, "deletedRows": 0, "more": False})
        self.assertEqual(body["cacheKeysRemoved"], 0)
        flush.assert_not_called()

    def test_the_cache_endpoint_is_service_account_only(self):
        status, _, _, flush = self.call("/openwind/erasure/cache", User(["Admin"], username="admin"))
        self.assertEqual(status, 403)
        flush.assert_not_called()
        status, body, _, flush = self.call("/openwind/erasure/cache", self.SERVICE)
        self.assertEqual((status, body), (200, {"cacheKeysRemoved": 4}))

    def get(self, path, caller, no_token=False):
        verify = mock.Mock(side_effect=RuntimeError("no token") if no_token else None)
        erase = mock.Mock()
        flush = mock.Mock()
        with mock.patch("flask_jwt_extended.verify_jwt_in_request", verify), \
                mock.patch("flask_jwt_extended.current_user", caller), \
                mock.patch.object(self.config, "erase_superset_data", erase), \
                mock.patch.object(self.config, "flush_superset_cache", flush):
            res = self.app.test_client().get(path)
        return res.status_code, json.loads(res.data), erase, flush

    def test_status_is_service_account_only(self):
        status, _, _, _ = self.get("/openwind/erasure/status", None, no_token=True)
        self.assertEqual(status, 401)
        status, body, _, _ = self.get("/openwind/erasure/status", User(["Admin"], username="admin"))
        self.assertEqual((status, body), (403, {"message": "forbidden"}))
        status, _, _, _ = self.get("/openwind/erasure/status", User(["ReportingAnalyst", f"tenant:{TENANT}"]))
        self.assertEqual(status, 403)
        status, _, _, _ = self.get("/openwind/erasure/status", User(["ReportingServiceAccount"], active=False))
        self.assertEqual(status, 401)

    def test_status_reports_stage2_from_superset_own_client_id_and_touches_nothing(self):
        for client_id, expected in (("client-id", True), ("", False)):
            with mock.patch.object(self.config, "_OAUTH_CLIENT_ID", client_id):
                status, body, erase, flush = self.get("/openwind/erasure/status", self.SERVICE)
            self.assertEqual(status, 200)
            self.assertEqual(set(body), {"stage2", "erasure", "owsubMarker", "version"})
            self.assertIs(body["stage2"], expected)
            self.assertIs(body["erasure"], True)
            self.assertIs(body["owsubMarker"], True)
            self.assertIsInstance(body["version"], str)
            erase.assert_not_called()
            flush.assert_not_called()

    def test_rate_limit_allows_up_to_limit_and_blocks_excess_with_429(self):
        # Test 10 requests allowed, 11th blocked with 429 and Retry-After header
        results = [
            (True, 9, 1000 + 60),
            (True, 8, 1000 + 60),
            (True, 7, 1000 + 60),
            (True, 6, 1000 + 60),
            (True, 5, 1000 + 60),
            (True, 4, 1000 + 60),
            (True, 3, 1000 + 60),
            (True, 2, 1000 + 60),
            (True, 1, 1000 + 60),
            (True, 0, 1000 + 60),
            (False, 0, 1000 + 60),
        ]
        with mock.patch.object(self.config, "check_erasure_rate_limit", side_effect=results), \
                mock.patch("time.time", return_value=1000):
            erase = mock.Mock(return_value={"matchedUsers": 1, "heldUsers": 0, "deletedRows": 1, "more": False})
            flush = mock.Mock(return_value=0)
            with mock.patch("flask_jwt_extended.verify_jwt_in_request", mock.Mock()), \
                    mock.patch("flask_jwt_extended.current_user", self.SERVICE), \
                    mock.patch("superset.db", mock.MagicMock()), \
                    mock.patch.object(self.config, "erase_superset_data", erase), \
                    mock.patch.object(self.config, "flush_superset_cache", flush):
                for i in range(10):
                    res = self.app.test_client().post("/openwind/erasure/user", json={"tenantId": TENANT, "subject": "1"})
                    self.assertEqual(res.status_code, 200)
                    self.assertEqual(res.headers.get("X-RateLimit-Limit"), "10")
                    self.assertEqual(res.headers.get("X-RateLimit-Remaining"), str(9 - i))
                    self.assertEqual(res.headers.get("X-RateLimit-Reset"), "1060")

                # 11th call gets 429 Too Many Requests
                res = self.app.test_client().post("/openwind/erasure/user", json={"tenantId": TENANT, "subject": "1"})
                self.assertEqual(res.status_code, 429)
                self.assertEqual(json.loads(res.data), {"message": "too many requests"})
                self.assertEqual(res.headers.get("Retry-After"), "60")
                self.assertEqual(res.headers.get("X-RateLimit-Limit"), "10")
                self.assertEqual(res.headers.get("X-RateLimit-Remaining"), "0")
                self.assertEqual(res.headers.get("X-RateLimit-Reset"), "1060")
                self.assertEqual(erase.call_count, 10)

    def test_unauthenticated_requests_do_not_check_rate_limit(self):
        with mock.patch.object(self.config, "check_erasure_rate_limit") as check_mock:
            status, _, _, _ = self.call("/openwind/erasure/user", None, no_token=True)
            self.assertEqual(status, 401)
            check_mock.assert_not_called()

    def test_forbidden_requests_do_not_check_rate_limit(self):
        with mock.patch.object(self.config, "check_erasure_rate_limit") as check_mock:
            status, _, _, _ = self.call(
                "/openwind/erasure/user", User(["Admin"], username="admin"), {"tenantId": TENANT, "subject": "1"}
            )
            self.assertEqual(status, 403)
            check_mock.assert_not_called()

    def test_rate_limit_applies_to_cache_flush_endpoint(self):
        with mock.patch.object(self.config, "check_erasure_rate_limit", return_value=(False, 0, 1060)), \
                mock.patch("time.time", return_value=1000):
            erase = mock.Mock()
            flush = mock.Mock()
            with mock.patch("flask_jwt_extended.verify_jwt_in_request", mock.Mock()), \
                    mock.patch("flask_jwt_extended.current_user", self.SERVICE), \
                    mock.patch.object(self.config, "erase_superset_data", erase), \
                    mock.patch.object(self.config, "flush_superset_cache", flush):
                res = self.app.test_client().post("/openwind/erasure/cache")
                self.assertEqual(res.status_code, 429)
                self.assertEqual(json.loads(res.data), {"message": "too many requests"})
                self.assertEqual(res.headers.get("Retry-After"), "60")
                flush.assert_not_called()

    def test_rate_limit_applies_to_tenant_purge_endpoint(self):
        with mock.patch.object(self.config, "check_erasure_rate_limit", return_value=(False, 0, 1060)), \
                mock.patch("time.time", return_value=1000):
            erase = mock.Mock()
            flush = mock.Mock()
            with mock.patch("flask_jwt_extended.verify_jwt_in_request", mock.Mock()), \
                    mock.patch("flask_jwt_extended.current_user", self.SERVICE), \
                    mock.patch.object(self.config, "erase_superset_data", erase), \
                    mock.patch.object(self.config, "flush_superset_cache", flush):
                res = self.app.test_client().post("/openwind/erasure/tenant", json={"tenantId": TENANT})
                self.assertEqual(res.status_code, 429)
                self.assertEqual(json.loads(res.data), {"message": "too many requests"})
                self.assertEqual(res.headers.get("Retry-After"), "60")
                erase.assert_not_called()

    def test_fail_open_at_endpoint_level_omits_quota_headers(self):
        with mock.patch.object(self.config, "check_erasure_rate_limit", return_value=(True, None, None)):
            erase = mock.Mock(return_value={"matchedUsers": 1, "heldUsers": 0, "deletedRows": 1, "more": False})
            flush = mock.Mock(return_value=0)
            with mock.patch("flask_jwt_extended.verify_jwt_in_request", mock.Mock()), \
                    mock.patch("flask_jwt_extended.current_user", self.SERVICE), \
                    mock.patch("superset.db", mock.MagicMock()), \
                    mock.patch.object(self.config, "erase_superset_data", erase), \
                    mock.patch.object(self.config, "flush_superset_cache", flush):
                res = self.app.test_client().post("/openwind/erasure/user", json={"tenantId": TENANT, "subject": "1"})
                self.assertEqual(res.status_code, 200)
                self.assertIsNone(res.headers.get("X-RateLimit-Limit"))
                self.assertIsNone(res.headers.get("X-RateLimit-Remaining"))
                self.assertIsNone(res.headers.get("X-RateLimit-Reset"))

    def test_status_endpoint_is_unthrottled_when_erasure_rate_limit_exceeded(self):
        with mock.patch.object(self.config, "check_erasure_rate_limit", return_value=(False, 0, 1060)):
            status, body, _, _ = self.get("/openwind/erasure/status", self.SERVICE)
            self.assertEqual(status, 200)
            self.assertTrue(body["erasure"])


if __name__ == "__main__":
    unittest.main()
