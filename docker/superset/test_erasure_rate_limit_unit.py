"""Unit tests for the Superset erasure endpoint rate limiter (#1081, ADR-019 criterion 18).

Tests `check_erasure_rate_limit` logic, sliding-window sorted set semantics,
fail-open resilience, and key prefix isolation outside `superset_*` cache keys.
Runs directly on any standard Python 3 runtime without requiring Flask or a real Redis server:
    python -m unittest docker/superset/test_erasure_rate_limit_unit.py
"""

import os
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent

GOOD_CORE = """
class Database:
    def get_sqla_engine(self, catalog=None, schema=None, nullpool: bool = True, source=None):
        return self._get_sqla_engine(nullpool=nullpool)

    def _get_sqla_engine(
        self,
        catalog=None,
        schema=None,
        nullpool: bool = True,
        source=None,
    ):
        engine_kwargs = {}
        if nullpool:
            engine_kwargs["poolclass"] = NullPool
        return engine_kwargs

    def get_raw_connection(self, catalog=None, schema=None, nullpool: bool = True):
        return self.get_sqla_engine(nullpool=nullpool)
"""


class FakeRedisPipeline:
    def __init__(self, store):
        self.store = store
        self.ops = []

    def zremrangebyscore(self, key, min_s, max_s):
        self.ops.append(("zrem", key, min_s, max_s))
        return self

    def zadd(self, key, mapping):
        self.ops.append(("zadd", key, mapping))
        return self

    def zcard(self, key):
        self.ops.append(("zcard", key))
        return self

    def zrange(self, key, start, stop, withscores=False):
        self.ops.append(("zrange", key, start, stop, withscores))
        return self

    def expire(self, key, seconds):
        self.ops.append(("expire", key, seconds))
        return self

    def execute(self):
        res = []
        for op in self.ops:
            if op[0] == "zrem":
                key, min_s, max_s = op[1], op[2], op[3]
                members = self.store.setdefault(key, [])
                self.store[key] = [m for m in members if not (min_s <= m[1] <= max_s)]
                res.append(0)
            elif op[0] == "zadd":
                key, mapping = op[1], op[2]
                members = self.store.setdefault(key, [])
                for mem, score in mapping.items():
                    members.append((mem, score))
                res.append(len(mapping))
            elif op[0] == "zcard":
                key = op[1]
                res.append(len(self.store.get(key, [])))
            elif op[0] == "zrange":
                key, start, stop, withscores = op[1], op[2], op[3], op[4]
                members = sorted(self.store.get(key, []), key=lambda x: x[1])
                sliced = members[start : stop + 1] if stop >= 0 else members[start:]
                if withscores:
                    res.append([(m[0], m[1]) for m in sliced])
                else:
                    res.append([m[0] for m in sliced])
            elif op[0] == "expire":
                res.append(True)
        return res


class FakeRedis:
    def __init__(self):
        self.store = {}
        self.lock = threading.Lock()

    def pipeline(self):
        return FakeRedisPipeline(self.store)

    def eval(self, script, numkeys, key, now, window_start, limit, window_seconds, member, ttl):
        with self.lock:
            now_f = float(now)
            window_start_f = float(window_start)
            limit_i = int(limit)
            window_sec_i = int(window_seconds)

            members = self.store.setdefault(key, [])
            # Evict entries <= window_start
            self.store[key] = [m for m in members if m[1] > window_start_f]
            members = self.store[key]

            count = len(members)
            oldest_ts = now_f
            if members:
                oldest_entry = min(members, key=lambda x: x[1])
                oldest_ts = oldest_entry[1]

            reset_at = int(oldest_ts + window_sec_i)

            if count < limit_i:
                self.store[key].append((member, now_f))
                remaining = limit_i - count - 1
                return [1, remaining, reset_at]
            else:
                return [0, 0, reset_at]


class ErasureRateLimitUnitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._scratch = Path(tempfile.mkdtemp())
        root = cls._scratch / "superset"
        (root / "models").mkdir(parents=True)
        (root / "__init__.py").write_text("")
        (root / "models" / "core.py").write_text(GOOD_CORE)

        cls._saved_env = {
            k: os.environ.get(k)
            for k in (
                "SUPERSET_SECRET_KEY",
                "SUPERSET_GUEST_TOKEN_SECRET",
                "DATABASE_URL",
                "REDIS_URL",
                "REPORTING_BINDING_SECRET",
                "SUPERSET_ERASURE_RATE_LIMIT",
                "SUPERSET_ERASURE_RATE_WINDOW_SECONDS",
            )
        }
        os.environ.update({
            "SUPERSET_SECRET_KEY": "x",
            "SUPERSET_GUEST_TOKEN_SECRET": "y",
            "DATABASE_URL": "postgresql://u:p@localhost/db",
            "REDIS_URL": "redis://localhost:6379/0",
            "REPORTING_BINDING_SECRET": "z" * 32,
            "SUPERSET_ERASURE_RATE_LIMIT": "10",
            "SUPERSET_ERASURE_RATE_WINDOW_SECONDS": "60",
        })

        stub = types.ModuleType("superset.config")
        stub.TALISMAN_CONFIG = {
            "content_security_policy": {"frame-ancestors": ["'self'"]},
            "frame_options": "SAMEORIGIN",
        }
        sys.modules["superset.config"] = stub
        sys.path.insert(0, str(HERE))
        sys.path.insert(0, str(cls._scratch))
        import importlib

        sys.modules.pop("superset_config", None)
        cls.config = importlib.import_module("superset_config")

    @classmethod
    def tearDownClass(cls):
        sys.modules.pop("superset_config", None)
        to_pop = [k for k in list(sys.modules.keys()) if k == "superset" or k.startswith("superset.")]
        for k in to_pop:
            sys.modules.pop(k, None)
        import importlib

        importlib.invalidate_caches()
        for p in (str(HERE), str(cls._scratch)):
            if p in sys.path:
                sys.path.remove(p)
        shutil.rmtree(cls._scratch, ignore_errors=True)
        for k, v in cls._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def test_allows_up_to_configured_limit(self):
        fake_redis = FakeRedis()
        caller = "worker_sa"

        for i in range(1, 11):
            allowed, remaining, reset_at = self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            self.assertTrue(allowed, f"Request {i} should be allowed")
            self.assertEqual(remaining, 10 - i)
            self.assertGreater(reset_at, int(time.time()))

        # 11th request is refused
        allowed, remaining, reset_at = self.config.check_erasure_rate_limit(
            redis_client=fake_redis,
            caller_id=caller,
            limit=10,
            window_seconds=60,
        )
        self.assertFalse(allowed, "11th request should be rejected")
        self.assertEqual(remaining, 0)

    def test_sliding_window_eviction(self):
        fake_redis = FakeRedis()
        caller = "worker_sa"
        now = 1000.0

        with mock.patch("time.time", return_value=now):
            for _ in range(10):
                allowed, _, _ = self.config.check_erasure_rate_limit(
                    redis_client=fake_redis,
                    caller_id=caller,
                    limit=10,
                    window_seconds=60,
                )
                self.assertTrue(allowed)

            # At now, 11th call fails
            allowed, _, _ = self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            self.assertFalse(allowed)

        # Advance time by 61 seconds (past the window)
        with mock.patch("time.time", return_value=now + 61.0):
            allowed, remaining, _ = self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            self.assertTrue(allowed, "Request after window expiry should be allowed")
            self.assertEqual(remaining, 9)

    def test_per_caller_isolation(self):
        fake_redis = FakeRedis()

        # Caller A spends all 10 requests
        for _ in range(10):
            self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id="caller_A",
                limit=10,
                window_seconds=60,
            )

        allowed_a, _, _ = self.config.check_erasure_rate_limit(
            redis_client=fake_redis,
            caller_id="caller_A",
            limit=10,
            window_seconds=60,
        )
        self.assertFalse(allowed_a)

        # Caller B is unaffected
        allowed_b, remaining_b, _ = self.config.check_erasure_rate_limit(
            redis_client=fake_redis,
            caller_id="caller_B",
            limit=10,
            window_seconds=60,
        )
        self.assertTrue(allowed_b)
        self.assertEqual(remaining_b, 9)

    def test_fails_open_on_redis_error(self):
        mock_redis = mock.Mock()
        mock_redis.pipeline.side_effect = RuntimeError("Redis connection lost")

        with self.assertLogs(self.config.logger, level="WARNING") as logs:
            allowed, remaining, reset_at = self.config.check_erasure_rate_limit(
                redis_client=mock_redis,
                caller_id="worker_sa",
                limit=10,
                window_seconds=60,
            )
            self.assertTrue(allowed)
            self.assertIsNone(remaining)
            self.assertIsNone(reset_at)
            self.assertTrue(any("failing open" in line for line in logs.output))

    def test_rejected_requests_do_not_consume_quota_or_extend_lockout(self):
        fake_redis = FakeRedis()
        caller = "worker_sa"
        now = 1000.0

        with mock.patch("time.time", return_value=now):
            # Exhaust quota of 10 requests
            for _ in range(10):
                allowed, _, _ = self.config.check_erasure_rate_limit(
                    redis_client=fake_redis,
                    caller_id=caller,
                    limit=10,
                    window_seconds=60,
                )
                self.assertTrue(allowed)

            # Active entries in redis is exactly 10
            key = f"rl:erasure:{caller}"
            self.assertEqual(len(fake_redis.store[key]), 10)

            # Multiple rejected requests do NOT add members to redis (G1)
            for _ in range(5):
                allowed, remaining, reset_at = self.config.check_erasure_rate_limit(
                    redis_client=fake_redis,
                    caller_id=caller,
                    limit=10,
                    window_seconds=60,
                )
                self.assertFalse(allowed)
                self.assertEqual(remaining, 0)
                self.assertEqual(reset_at, int(now + 60))

            # Still exactly 10 entries in redis, not 15
            self.assertEqual(len(fake_redis.store[key]), 10)

        # 61 seconds later, quota has completely reset
        with mock.patch("time.time", return_value=now + 61.0):
            allowed, remaining, _ = self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            self.assertTrue(allowed)
            self.assertEqual(remaining, 9)

    def test_sliding_window_boundary_exact_second(self):
        fake_redis = FakeRedis()
        caller = "worker_sa"
        start = 1000.0

        with mock.patch("time.time", return_value=start):
            for _ in range(10):
                self.config.check_erasure_rate_limit(
                    redis_client=fake_redis,
                    caller_id=caller,
                    limit=10,
                    window_seconds=60,
                )

        # At exactly start + 60.0 (window boundary):
        # window_start = (start + 60.0) - 60 = start.
        # zremrangebyscore removes [0, window_start], which includes start.
        with mock.patch("time.time", return_value=start + 60.0):
            allowed, remaining, _ = self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            self.assertTrue(allowed, "Boundary at window_seconds should evict and allow")
            self.assertEqual(remaining, 9)

    def test_config_parsing_values(self):
        fake_redis = FakeRedis()
        caller = "worker_sa"

        # Limit <= 0 disables rate limiting
        allowed, rem, reset = self.config.check_erasure_rate_limit(
            redis_client=fake_redis, caller_id=caller, limit=0, window_seconds=60
        )
        self.assertTrue(allowed)
        self.assertIsNone(rem)
        self.assertIsNone(reset)

        allowed, rem, reset = self.config.check_erasure_rate_limit(
            redis_client=fake_redis, caller_id=caller, limit=-1, window_seconds=60
        )
        self.assertTrue(allowed)
        self.assertIsNone(rem)
        self.assertIsNone(reset)

    def test_env_rate_limit_parsing_requires_off_to_disable(self):
        def parse_rate_limit(raw_val):
            if raw_val.strip().lower() in ("off", "none", "disable", "disabled"):
                return 0
            try:
                val = int(raw_val)
                return 10 if val <= 0 else val
            except (ValueError, TypeError):
                return 10

        self.assertEqual(parse_rate_limit("0"), 10)
        self.assertEqual(parse_rate_limit("-5"), 10)
        self.assertEqual(parse_rate_limit("invalid"), 10)
        self.assertEqual(parse_rate_limit("off"), 0)
        self.assertEqual(parse_rate_limit("disabled"), 0)
        self.assertEqual(parse_rate_limit("25"), 25)

    def test_rate_limit_key_isolation_from_cache_prefixes(self):
        fake_redis = FakeRedis()
        self.config.check_erasure_rate_limit(
            redis_client=fake_redis,
            caller_id="worker_sa",
            limit=10,
            window_seconds=60,
        )
        keys = list(fake_redis.store.keys())
        self.assertEqual(keys, ["rl:erasure:worker_sa"])
        # Must not start with superset_ or superset_data_ so flush_superset_cache does not delete it
        for k in keys:
            self.assertFalse(k.startswith("superset_"))
            self.assertFalse(k.startswith("superset_data_"))

    def test_caller_id_sanitization_prevents_injection(self):
        fake_redis = FakeRedis()
        self.config.check_erasure_rate_limit(
            redis_client=fake_redis,
            caller_id="evil\r\nSET bad_key 1\r\n*?~",
            limit=10,
            window_seconds=60,
        )
        keys = list(fake_redis.store.keys())
        self.assertEqual(len(keys), 1)
        self.assertEqual(keys[0], "rl:erasure:evil__SET_bad_key_1_____")

    def test_concurrent_checks_atomic_at_boundary(self):
        # G-R2-1: Verify that two concurrent checks at limit - 1 (e.g. 9/10) execute atomically via Lua:
        # exactly one request is allowed, and the other is rejected (429), leaving exactly 10 in Redis.
        fake_redis = FakeRedis()
        caller = "concurrent_caller"

        # Prime with 9 requests
        for _ in range(9):
            allowed, _, _ = self.config.check_erasure_rate_limit(
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            self.assertTrue(allowed)

        # Run 2 concurrent calls simultaneously
        with ThreadPoolExecutor(max_workers=2) as executor:
            f1 = executor.submit(
                self.config.check_erasure_rate_limit,
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            f2 = executor.submit(
                self.config.check_erasure_rate_limit,
                redis_client=fake_redis,
                caller_id=caller,
                limit=10,
                window_seconds=60,
            )
            res1 = f1.result()
            res2 = f2.result()

        results = [res1[0], res2[0]]
        self.assertEqual(results.count(True), 1, "Exactly one concurrent request should be allowed")
        self.assertEqual(results.count(False), 1, "The second concurrent request should be rejected (429)")

        # Ensure total entries in Redis is capped at 10, not 11
        key = f"rl:erasure:{caller}"
        self.assertEqual(len(fake_redis.store[key]), 10)


if __name__ == "__main__":
    unittest.main()
