// mixed-write.js — k6 script for issue #1019 (the write path under load).
//
// pool-ceiling.js is GET-only. This one drives a mix of reads and the three writes the issue names:
// ticket create, transition and comment, across N tenants (one token each), so the connection pools,
// the outbox, row-level security and the schema cache see write traffic.
//
// The target below is the PLACEHOLDER the owner recorded on #1019 on 2026-12-09, not a requirement:
// 20 tenants, about 100 requests per second in all, 60% reads / 25% creates / 10% transitions /
// 5% comments. Replace it when a real pilot-scale number exists.
//
// Numbers from a laptop or the local compose stack only prove the tooling works. Say which it was:
// pass RUN_LABEL (for example "local-tooling-validation" or "prod-like-box") and it is printed with the result.
//
// Setup (see README.md "Write-path run" for the whole recipe), in short:
//   1. a THROWAWAY database and API (never one a person uses): scripts/load-test/provision-tenants.sh
//   2. scripts/load-test/mock-issuer.mjs mints one token per tenant
//   3. docker run --rm -i --network host -e BASE_URL -e TOKENS_FILE=/data/tokens.txt -e RUN_LABEL \
//        -v "$(pwd)/scripts/load-test:/scripts" -v "$WORK:/data" grafana/k6 run /scripts/mixed-write.js
//
// Each tenant sends its own X-Forwarded-For, as it would from its own office. Without that every
// request shares one address and the per-IP limiter (500 a minute) measures itself, not the database.

import http from "k6/http";
import { check, fail } from "k6";
import { Counter } from "k6/metrics";
import exec from "k6/execution";

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const RATE = parseFloat(__ENV.RATE || "100"); // total requests per second, PLACEHOLDER
const DURATION = __ENV.DURATION || "5m"; // PLACEHOLDER
const SEED_TICKETS = parseInt(__ENV.SEED_TICKETS || "200", 10); // per tenant, so listings are not on an empty table
const RUN_LABEL = __ENV.RUN_LABEL || "UNLABELLED";
const SUMMARY_FILE = __ENV.SUMMARY_FILE || "";
const TOKENS_FILE = __ENV.TOKENS_FILE || "/data/tokens.txt";

// Weights, PLACEHOLDER. They must add up to 100.
const MIX = [
  ["read", parseInt(__ENV.MIX_READ || "60", 10)],
  ["create", parseInt(__ENV.MIX_CREATE || "25", 10)],
  ["transition", parseInt(__ENV.MIX_TRANSITION || "10", 10)],
  ["comment", parseInt(__ENV.MIX_COMMENT || "5", 10)],
];
if (MIX.reduce((n, [, w]) => n + w, 0) !== 100) {
  throw new Error(
    "MIX_READ + MIX_CREATE + MIX_TRANSITION + MIX_COMMENT must add up to 100",
  );
}

const TOKENS = open(TOKENS_FILE)
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean);
if (TOKENS.length === 0) {
  throw new Error(
    `no tokens in ${TOKENS_FILE}: run mock-issuer.mjs first (README.md, "Write-path run")`,
  );
}

// A 429 is the limiter answering, not the database failing. It is not counted as an error, but it is
// counted, and a run with any is reported as limiter-bound, because then the latency says little.
const rateLimited = new Counter("rate_limited");
const OK = http.expectedStatuses({ min: 200, max: 299 }, 429);

export const options = {
  // Seeding SEED_TICKETS per tenant takes minutes at the default size (k6's default limit is 60 s).
  setupTimeout: __ENV.SETUP_TIMEOUT || "15m",
  summaryTrendStats: [
    "avg",
    "min",
    "med",
    "max",
    "p(90)",
    "p(95)",
    "p(99)",
    "count",
  ],
  scenarios: {
    mixed_write: {
      executor: "constant-arrival-rate",
      rate: RATE,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: Math.max(20, Math.ceil(RATE)),
      maxVUs: Math.max(100, Math.ceil(RATE) * 4),
    },
  },
  thresholds: {
    // Pass criteria the owner recorded on #1019: under 1% errors (429s excluded), p95 under 500 ms for
    // reads and under 1 s for writes. "No pool-wait queue" and "outbox lag back to zero" are read from
    // PgBouncer and the database after the run (README.md), not from k6.
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:read}": ["p(95)<500"],
    "http_req_duration{name:create}": ["p(95)<1000"],
    "http_req_duration{name:transition}": ["p(95)<1000"],
    "http_req_duration{name:comment}": ["p(95)<1000"],
  },
};

function headers(index, token) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    // 10.x.y.z, one address per tenant (up to 65,000).
    "X-Forwarded-For": `10.${Math.floor(index / 250)}.${index % 250}.1`,
  };
}

function dueDate() {
  return new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
}

function createBody(tenant, label) {
  return JSON.stringify({
    entityTypeId: tenant.entityTypeId,
    workflowId: tenant.workflowId,
    fields: { title: label },
    dueDate: dueDate(),
    remark: "load test",
  });
}

function call(method, path, body, tenant, name) {
  const res = http.request(method, `${BASE_URL}${path}`, body, {
    headers: tenant.headers,
    tags: { name },
    responseCallback: OK,
  });
  if (res.status === 429) rateLimited.add(1);
  return res;
}

// Runs once. Finds each tenant's ticket type and workflow (installing the helpdesk module if the
// tenant has none), learns the first transition, and seeds tickets so reads and transitions have data.
export function setup() {
  const tenants = TOKENS.map((token, index) => {
    const h = headers(index, token);
    const get = (path) =>
      http.get(`${BASE_URL}${path}`, { headers: h, tags: { name: "setup" } });

    let types = get("/entity-types");
    if (types.status !== 200)
      fail(
        `tenant ${index + 1}: GET /entity-types gave ${types.status} (is the token valid for this API?)`,
      );
    let ticket = types.json("data").find((t) => t.name === "ticket");
    if (!ticket) {
      const install = http.post(`${BASE_URL}/modules/helpdesk/install`, "{}", {
        headers: h,
        tags: { name: "setup" },
      });
      if (install.status !== 201)
        fail(`tenant ${index + 1}: installing helpdesk gave ${install.status}`);
      types = get("/entity-types");
      ticket = types.json("data").find((t) => t.name === "ticket");
    }
    const workflow = get("/workflows")
      .json("data")
      .find((w) => w.entityTypeId === ticket.id);
    if (!workflow) fail(`tenant ${index + 1}: no workflow for the ticket type`);
    return {
      index,
      headers: h,
      entityTypeId: ticket.id,
      workflowId: workflow.id,
      tickets: [],
      transitionId: null,
    };
  });

  for (const tenant of tenants) {
    for (let n = 0; n < SEED_TICKETS; n += 20) {
      const batch = [];
      for (let k = n; k < Math.min(n + 20, SEED_TICKETS); k++) {
        batch.push([
          "POST",
          `${BASE_URL}/entities`,
          createBody(tenant, `seed ${k}`),
          { headers: tenant.headers, tags: { name: "setup" } },
        ]);
      }
      for (const res of http.batch(batch)) {
        if (res.status !== 201)
          fail(
            `tenant ${tenant.index + 1}: seeding a ticket gave ${res.status}`,
          );
        tenant.tickets.push(res.json("data").id);
      }
    }
    const first = http.get(
      `${BASE_URL}/entities/${tenant.tickets[0]}/transitions`,
      { headers: tenant.headers, tags: { name: "setup" } },
    );
    const open = first.json("data")[0];
    if (!open)
      fail(
        `tenant ${tenant.index + 1}: the first ticket has no transition to run`,
      );
    tenant.transitionId = open.id;
  }
  return { tenants };
}

function pick() {
  let roll = Math.random() * 100;
  for (const [name, weight] of MIX) {
    if (roll < weight) return name;
    roll -= weight;
  }
  return "read";
}

export default function (data) {
  const n = exec.scenario.iterationInTest;
  const tenants = data.tenants;
  const tenant = tenants[n % tenants.length];
  // The ticket's turn for a transition: each seeded ticket leaves "open" once. When they run out, a
  // fresh ticket is created first (tagged apart) so the transition still has something to move.
  const turn = Math.floor(n / tenants.length);

  switch (pick()) {
    case "read": {
      const res = call(
        "GET",
        `/entities?entityTypeId=${tenant.entityTypeId}&limit=20`,
        null,
        tenant,
        "read",
      );
      check(res, { "read ok": (r) => r.status === 200 || r.status === 429 });
      break;
    }
    case "create": {
      const res = call(
        "POST",
        "/entities",
        createBody(tenant, `load ${n}`),
        tenant,
        "create",
      );
      check(res, { "create ok": (r) => r.status === 201 || r.status === 429 });
      break;
    }
    case "transition": {
      let id = tenant.tickets[turn];
      if (id === undefined) {
        const made = call(
          "POST",
          "/entities",
          createBody(tenant, `for transition ${n}`),
          tenant,
          "create_for_transition",
        );
        if (made.status !== 201) break;
        id = made.json("data").id;
      }
      const res = call(
        "POST",
        `/entities/${id}/transitions`,
        JSON.stringify({ transitionId: tenant.transitionId }),
        tenant,
        "transition",
      );
      check(res, {
        "transition ok": (r) =>
          r.status === 200 || r.status === 201 || r.status === 429,
      });
      break;
    }
    default: {
      const id = tenant.tickets[n % tenant.tickets.length];
      const res = call(
        "POST",
        `/entities/${id}/comments`,
        JSON.stringify({ text: `load comment ${n}` }),
        tenant,
        "comment",
      );
      check(res, { "comment ok": (r) => r.status === 201 || r.status === 429 });
    }
  }
}

export function handleSummary(data) {
  const line = (name) => {
    const m = data.metrics[`http_req_duration{name:${name}}`];
    return m
      ? `${name}: n=${m.values.count ?? "?"} p50=${m.values.med.toFixed(0)}ms p95=${m.values["p(95)"].toFixed(0)}ms`
      : `${name}: no requests`;
  };
  const limited = data.metrics.rate_limited
    ? data.metrics.rate_limited.values.count
    : 0;
  const failed = data.metrics.http_req_failed.values.rate;
  const text =
    `\n== mixed-write summary [${RUN_LABEL}] — PLACEHOLDER target: ${TOKENS.length} tenants, ${RATE} req/s, ${DURATION}, ` +
    `mix ${MIX.map(([n, w]) => `${n} ${w}%`).join(" / ")} ==\n` +
    `${["read", "create", "transition", "comment"].map(line).join("\n")}\n` +
    `error_rate=${(failed * 100).toFixed(2)}% (429s excluded)  rate_limited=${limited}\n` +
    (limited > 0
      ? "WARNING: some requests were rate limited, so this run is limiter-bound, not database-bound.\n"
      : "") +
    (RUN_LABEL === "UNLABELLED"
      ? "WARNING: no RUN_LABEL. Say whether this was the local stack or a production-like box.\n"
      : "") +
    "Now read PgBouncer SHOW POOLS, pg_stat_activity, Redis used_memory and the outbox backlog (README.md).\n";
  const out = { stdout: text };
  if (SUMMARY_FILE) out[SUMMARY_FILE] = JSON.stringify(data, null, 2);
  return out;
}
