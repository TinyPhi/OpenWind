# 2026-12-09 — The line-items fuzz test stops timing out on a loaded CI runner

The R19 fuzz test (10,000 random strings) from the line-items package failed once in CI on an unrelated pull request: `Test timed out in 5000ms` (5118 ms). Locally the same file runs in about 0.4 s.

## Cause

- 20,000 `expect()` calls inside the loop, which are slow under the CI runner's load.
- The speed check asserted on the single slowest string, so one garbage-collection pause on a busy runner could fail it too, and it says nothing about the parser.

## Done

- The typed-result checks collect any wrong shape and assert once after the loop.
- The speed check uses the 99th percentile of per-string time (still 50 ms, 5x the spec's 10 ms).
- An explicit 60 s timeout.

## Checked

- The package's 125 tests pass; typecheck and lint clean.
- Can it fail: with 2% of strings made 60 ms slow, the test fails; with a wrong result shape accepted as a failure, it fails. The file was restored byte-identical.
