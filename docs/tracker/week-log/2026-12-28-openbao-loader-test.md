# 2026-12-28: OpenBao loader test on main

- The Python loader's secret-ID-from-file test failed on `main`: the fake OpenBao replied before reading the request body, so the body was often lost. It now replies after the request has arrived. The loader is unchanged.
