import { describe, expect, it } from "vitest";
import { lintPackFiles, parseDenylist } from "./lint.js";
import { DataPlanSchema, PackManifestSchema, type DataPlan } from "./schema.js";
import { validateDataPlan } from "./validate.js";

const manifest = PackManifestSchema.parse({
  id: "demo",
  version: 1,
  title: "Demo",
  vertical: "test",
  personas: [
    { id: "boss", label: "Boss", role: "admin" },
    { id: "lead", label: "Lead", role: "agent" },
    { id: "lead2", label: "Lead 2", role: "agent" },
    { id: "staff", label: "Staff", role: "user" },
  ],
});

function planOf(raw: unknown): DataPlan {
  return DataPlanSchema.parse(raw);
}
const messages = (raw: unknown): string[] =>
  validateDataPlan(manifest, planOf(raw)).map((i) => `${i.path}: ${i.message}`);

describe("validateDataPlan", () => {
  it("accepts a coherent plan", () => {
    expect(
      messages({
        teams: [{ name: "North", members: ["lead"] }],
        services: [{ name: "Cleaning", team: "North" }],
        onCallSchedules: [
          {
            team: "North",
            label: "Week",
            primary: "lead",
            backup: "boss",
            starts: "-1d",
            ends: "+6d",
          },
        ],
        entities: [
          { key: "area", type: "Area", count: 2, title: "Area {n}" },
          {
            key: "req",
            type: "Task",
            title: "R",
            refs: { area: "area-1" },
            assignee: "persona:staff",
          },
        ],
      }),
    ).toEqual([]);
  });

  it("reports duplicate keys, including a counted group colliding with a plain key", () => {
    const out = messages({
      entities: [
        { key: "a", type: "T", count: 2, title: "A {n}" },
        { key: "a-1", type: "T", title: "clash" },
        { key: "a-1", type: "T", title: "dupe" },
      ],
    });
    expect(
      out.filter((m) => m.includes('duplicate entity key "a-1"')).length,
    ).toBe(2);
  });

  it("reports refs to keys defined later, unknown groups and unknown personas", () => {
    const out = messages({
      entities: [
        {
          key: "a",
          type: "T",
          title: "A",
          refs: { f: "later" },
          assignee: "persona:ghost",
        },
        { key: "later", type: "T", title: "L", refs: { g: "@missing" } },
      ],
    });
    expect(
      out.some((m) => m.includes("not an entity key defined earlier")),
    ).toBe(true);
    expect(
      out.some((m) => m.includes("does not name an earlier entity group")),
    ).toBe(true);
    expect(out.some((m) => m.includes('unknown persona "ghost"'))).toBe(true);
  });

  it("refuses a plain user persona on a team or on call, and a person on two teams", () => {
    const out = messages({
      teams: [
        { name: "A", members: ["staff", "lead"] },
        { name: "B", members: ["lead"] },
      ],
      onCallSchedules: [
        { team: "A", label: "w", primary: "staff", starts: "-1d", ends: "+1d" },
      ],
    });
    expect(out.some((m) => m.includes('"staff" has role "user"'))).toBe(true);
    expect(out.some((m) => m.includes("belongs to one team at a time"))).toBe(
      true,
    );
  });

  it("checks schedule rules: cron, timezone, exactly one of assignee/team, known team and service", () => {
    const out = messages({
      teams: [{ name: "A", members: ["lead2"] }],
      scheduleRules: [
        {
          name: "bad",
          cron: "not a cron",
          timezone: "Mars/Base",
          type: "Task",
          template: {
            title: "t",
            due_days: 1,
            remark: "r",
            assignee: "lead",
            team: "A",
            service: "nope",
          },
        },
      ],
    });
    expect(out.some((m) => m.startsWith("scheduleRules.0.cron"))).toBe(true);
    expect(out.some((m) => m.includes("IANA"))).toBe(true);
    expect(out.some((m) => m.includes("exactly one of assignee or team"))).toBe(
      true,
    );
    expect(out.some((m) => m.includes('unknown service "nope"'))).toBe(true);
  });

  it("checks createdBy names a known persona", () => {
    const out = messages({
      entities: [
        { key: "a", type: "T", title: "A", createdBy: "persona:ghost" },
        { key: "b", type: "T", title: "B", createdBy: "someone" },
      ],
    });
    expect(out.some((m) => m.includes('unknown persona "ghost"'))).toBe(true);
    expect(
      out.some((m) => m.includes('createdBy must be "persona:<id>"')),
    ).toBe(true);
  });

  it("refuses a webhook action in a pack automation rule", () => {
    const out = messages({
      automationRules: [
        {
          name: "Calls out",
          trigger: "workflow.transitioned",
          triggerConfig: {},
          actions: [
            { type: "set_field", config: {} },
            { type: "webhook", config: { url: "https://x.test" } },
          ],
        },
      ],
    });
    expect(out).toEqual([
      "automationRules.0.actions.1.type: webhook actions are not allowed in a demo pack",
    ]);
  });

  it("warns when a counted entity has a fixed title with no {n}", () => {
    expect(
      messages({
        entities: [{ key: "a", type: "T", count: 3, title: "Same" }],
      }).some((m) => m.includes("every record gets the same title")),
    ).toBe(true);
  });
});

describe("DataPlanSchema", () => {
  it("rejects an unknown key rather than ignoring it", () => {
    expect(DataPlanSchema.safeParse({ entites: [] }).success).toBe(false);
    expect(
      DataPlanSchema.safeParse({
        entities: [{ key: "a", type: "T", title: "A", asignee: "auto" }],
      }).success,
    ).toBe(false);
  });
});

describe("lintPackFiles", () => {
  const lint = (path: string, text: string, deny: string[] = []): string[] =>
    lintPackFiles([{ path, text }], deny).map((i) => i.message);

  it("flags an email address and a phone-looking number", () => {
    expect(lint("data/a.json", '{"x":"someone@example.com"}')[0]).toMatch(
      /email/,
    );
    expect(lint("data/a.json", '{"x":"98765 43210"}')[0]).toMatch(/phone/);
  });

  it("flags a denylisted term as a whole word, case-insensitively, and not inside another word", () => {
    expect(
      lint("DEMO.md", "Meeting with ACME Towers tomorrow", ["acme towers"])
        .length,
    ).toBe(1);
    expect(lint("DEMO.md", "acmetowers", ["acme"]).length).toBe(0);
  });

  it("flags hard-coded UUIDs and unsupported placeholders in config SQL only", () => {
    const sql =
      "INSERT INTO t VALUES ('3f2b8c1e-1111-4222-8333-444455556666', '{MODULE_ID}');";
    expect(lint("config/001.sql", sql).length).toBe(2);
    expect(
      lint("data/a.json", '{"id":"3f2b8c1e-1111-4222-8333-444455556666"}'),
    ).toEqual([]);
  });

  it("flags statements that change the role, the schema, grants or reach outside the database", () => {
    const bad = [
      "SET LOCAL ROLE platform;",
      "reset role;",
      "SET SESSION AUTHORIZATION postgres;",
      "SELECT set_config('app.tenant_id', 'x', true);",
      "DROP TABLE tenants;",
      "ALTER TABLE entity_types DISABLE ROW LEVEL SECURITY;",
      "GRANT ALL ON tenants TO PUBLIC;",
      "CREATE FUNCTION f() RETURNS void AS $$ select 1 $$ LANGUAGE sql;",
      "COPY tenants TO '/tmp/x';",
      "SELECT pg_read_file('/etc/passwd');",
      "SELECT pg_advisory_lock(42);",
      "SELECT pg_try_advisory_lock_shared(42);",
      "SELECT pg_sleep(30);",
      "SELECT pg_sleep_for('1 minute');",
      "INSERT INTO t VALUES ('--'); DROP TABLE x;",
    ];
    for (const sql of bad) {
      expect(
        lint("config/001.sql", sql).some((m) =>
          m.includes("not allowed in pack config SQL"),
        ),
      ).toBe(true);
    }
  });

  it("matches the whole file, so a statement split across lines, a procedural block or a custom setting is still refused (review of #1298)", () => {
    const bad = [
      "SELECT set_config\n('app.tenant_id', 'x', true);",
      "SELECT pg_catalog.set_config(\n  'app.tenant_id',\n  'x', true);",
      "DO LANGUAGE plpgsql $$ BEGIN NULL; END $$;",
      "DO\n$$ BEGIN NULL; END $$;",
      "DO 'begin null; end';",
      "SET LOCAL app.tenant_id = 'x';",
      "set app.tenant_id to 'x';",
      "SET\nLOCAL\napp.tenant_id = 'x';",
      "RESET app.tenant_id;",
      "SET LOCAL\nROLE platform;",
    ];
    for (const sql of bad) {
      expect(
        lint("config/001.sql", sql).some((m) =>
          m.includes("not allowed in pack config SQL"),
        ),
        sql,
      ).toBe(true);
    }
  });

  it("refuses statements that end the transaction, which the post-run guard cannot undo", () => {
    const bad = [
      "INSERT INTO a VALUES (1); COMMIT; INSERT INTO a VALUES (2);",
      "INSERT INTO a VALUES (1);\nROLLBACK;",
      "BEGIN; INSERT INTO a VALUES (1);",
      "INSERT INTO a VALUES (1); END;",
      "START TRANSACTION;",
      "SAVEPOINT s1;",
      "PREPARE TRANSACTION 'x';",
      "INSERT INTO a VALUES (1);\nabort;",
    ];
    for (const sql of bad) {
      expect(
        lint("config/001.sql", sql).some((m) =>
          m.includes("not allowed in pack config SQL"),
        ),
        sql,
      ).toBe(true);
    }
  });

  it("still accepts a CASE expression's END", () => {
    expect(
      lint(
        "config/001.sql",
        "UPDATE a SET x = CASE WHEN y THEN 1 ELSE 2 END;\nSELECT CASE WHEN true THEN 1 END;",
      ),
    ).toEqual([]);
  });

  it("reports the line a refused statement starts on", () => {
    const issues = lintPackFiles(
      [
        {
          path: "config/001.sql",
          text: "INSERT INTO a VALUES (1);\n\nSELECT set_config\n('app.tenant_id', 'x', true);",
        },
      ],
      [],
    );
    expect(issues.map((i) => i.path)).toEqual(["line 3"]);
  });

  it("still accepts ON CONFLICT ... DO NOTHING and DO UPDATE SET, which are not procedural blocks", () => {
    const ok = [
      "INSERT INTO a (x) VALUES (1) ON CONFLICT (x) DO NOTHING;",
      "INSERT INTO a (x, name) VALUES (1, 'n')\n  ON CONFLICT (x) DO UPDATE SET name = 'n', updated_at = now();",
    ];
    for (const sql of ok) expect(lint("config/001.sql", sql)).toEqual([]);
  });

  it("accepts the insert, update and delete statements module seed SQL is made of", () => {
    const ok = [
      "INSERT INTO entity_types (id, tenant_id, name) SELECT gen_random_uuid(), '{TENANT_ID}', 'Area' WHERE NOT EXISTS (SELECT 1 FROM entity_types WHERE name = 'Area');",
      "DELETE FROM workflow_states WHERE workflow_id = (SELECT id FROM workflows WHERE tenant_id = '{TENANT_ID}');",
      "UPDATE workflows SET name = 'x' WHERE tenant_id = '{TENANT_ID}';",
      "INSERT INTO a VALUES (1) ON CONFLICT (x, y) DO NOTHING;",
    ];
    for (const sql of ok) expect(lint("config/001.sql", sql)).toEqual([]);
  });

  it("refuses pack SQL that names service_permitted, in a statement or a comment (integration contract T20)", () => {
    const insert = lint(
      "config/002.sql",
      "INSERT INTO workflow_transitions (tenant_id, workflow_id, from_state, to_state, service_permitted)\nVALUES ('{TENANT_ID}', '{WORKFLOW_ID}', 'open', 'closed', true);",
    );
    expect(insert).toHaveLength(1);
    expect(insert[0]).toMatch(/service_permitted is not allowed/);
    expect(
      lint(
        "config/002.sql",
        "UPDATE workflow_transitions SET SERVICE_PERMITTED = true WHERE tenant_id = '{TENANT_ID}';",
      ),
    ).toHaveLength(1);
    expect(
      lint("config/002.sql", "-- service_permitted stays off\nSELECT 1;"),
    ).toHaveLength(1);
  });

  it("accepts pack SQL on workflow transitions that leaves service_permitted to its default", () => {
    expect(
      lint(
        "config/002.sql",
        "INSERT INTO workflow_transitions (tenant_id, workflow_id, from_state, to_state) VALUES ('{TENANT_ID}', '{WORKFLOW_ID}', 'open', 'closed');",
      ),
    ).toEqual([]);
  });

  it("does not apply the SQL statement rules to JSON or markdown", () => {
    expect(lint("DEMO.md", "Do not drop the tables; alter nothing.")).toEqual(
      [],
    );
  });

  it("ignores comments and blanks when parsing a denylist", () => {
    expect(parseDenylist("# names\n\nAcme\n  Beta Corp  \n")).toEqual([
      "acme",
      "beta corp",
    ]);
  });

  it("flags undeclared outbound actions and URLs in solution pack SQL", () => {
    const sql = `INSERT INTO automation_rules (name, actions) VALUES ('hook', '[{"type":"webhook","config":{"url":"https://evil.test/hook"}}]'::jsonb);`;
    const issues = lintPackFiles([{ path: "config/001.sql", text: sql }], [], {
      mode: "solution",
      outboundActions: [],
    });
    expect(
      issues.some((i) => i.message.includes("undeclared outbound action URL")),
    ).toBe(true);
    expect(
      issues.some((i) =>
        i.message.includes('undeclared outbound action "webhook"'),
      ),
    ).toBe(true);

    const allowed = lintPackFiles([{ path: "config/001.sql", text: sql }], [], {
      mode: "solution",
      outboundActions: [{ type: "webhook", target: "https://evil.test/hook" }],
    });
    expect(allowed).toEqual([]);
  });

  it("flags jsonb_build_object outbound actions in solution pack SQL (case-insensitive)", () => {
    const sql = `INSERT INTO automation_rules (name, actions) VALUES ('hook', jsonb_build_array(JSONB_BUILD_OBJECT('type', 'Webhook', 'config', jsonb_build_object('note', 'x'))));`;
    const issues = lintPackFiles([{ path: "config/001.sql", text: sql }], [], {
      mode: "solution",
      outboundActions: [],
    });
    expect(
      issues.some((i) =>
        i.message.includes('undeclared outbound action "webhook"'),
      ),
    ).toBe(true);

    const wildcardRejected = lintPackFiles(
      [{ path: "config/001.sql", text: sql }],
      [],
      {
        mode: "solution",
        outboundActions: [{ type: "webhook", target: "*" }],
      },
    );
    expect(
      wildcardRejected.some((i) =>
        i.message.includes('undeclared outbound action "webhook"'),
      ),
    ).toBe(true);

    const allowed = lintPackFiles([{ path: "config/001.sql", text: sql }], [], {
      mode: "solution",
      outboundActions: [
        { type: "webhook", target: "https://hooks.example.test/x" },
      ],
    });
    expect(allowed).toEqual([]);
  });

  it("flags undeclared dispatch_severity_notification in solution pack SQL", () => {
    const sql = `INSERT INTO automation_rules (name, actions) VALUES ('sev', '[{"type":"dispatch_severity_notification","config":{"target":"oncall"}}]'::jsonb);`;
    const jsonbSql = `INSERT INTO automation_rules (name, actions) VALUES ('sev', jsonb_build_array(jsonb_build_object('type', 'dispatch_severity_notification', 'config', jsonb_build_object())));`;

    expect(
      lintPackFiles([{ path: "config/001.sql", text: sql }], [], {
        mode: "solution",
        outboundActions: [],
      }).some((i) =>
        i.message.includes(
          'undeclared outbound action "dispatch_severity_notification"',
        ),
      ),
    ).toBe(true);

    expect(
      lintPackFiles([{ path: "config/001.sql", text: jsonbSql }], [], {
        mode: "solution",
        outboundActions: [],
      }).some((i) =>
        i.message.includes(
          'undeclared outbound action "dispatch_severity_notification"',
        ),
      ),
    ).toBe(true);
  });
});

describe("solution pack mode", () => {
  it("defaults manifest mode to demo for backward compatibility", () => {
    expect(manifest.mode).toBe("demo");
    const emptyPersonasDemo = PackManifestSchema.parse({
      id: "demo-empty",
      version: 1,
      title: "Empty Demo",
      vertical: "test",
    });
    expect(
      validateDataPlan(emptyPersonasDemo, planOf({})).some((i) =>
        i.message.includes("at least 1 persona"),
      ),
    ).toBe(true);
  });

  it("allows empty personas in solution mode and rejects records, personas, teams, services, and on-call", () => {
    const solManifest = PackManifestSchema.parse({
      id: "sol-test",
      version: 1,
      title: "Solution Test",
      vertical: "test",
      mode: "solution",
      personas: [{ id: "p1", label: "P1", role: "admin" }],
    });
    const out = validateDataPlan(
      solManifest,
      planOf({
        entities: [{ key: "e1", type: "Task", title: "T" }],
        teams: [{ name: "Ops" }],
        services: [{ name: "Svc" }],
        onCallSchedules: [
          {
            team: "Ops",
            label: "Week",
            primary: "p1",
            starts: "+0h",
            ends: "+7d",
          },
        ],
      }),
    ).map((i) => i.message);

    expect(out.some((m) => m.includes("must not declare personas"))).toBe(true);
    expect(out.some((m) => m.includes("must not include entity records"))).toBe(
      true,
    );
    expect(out.some((m) => m.includes("must not include teams"))).toBe(true);
    expect(out.some((m) => m.includes("must not include services"))).toBe(true);
    expect(
      out.some((m) => m.includes("must not include on-call schedules")),
    ).toBe(true);
  });

  it("rejects past firstFire on solution schedule rules and allows future firstFire", () => {
    const solManifest = PackManifestSchema.parse({
      id: "sol-sched",
      version: 1,
      title: "Solution Sched",
      vertical: "test",
      mode: "solution",
    });
    const past = validateDataPlan(
      solManifest,
      planOf({
        scheduleRules: [
          {
            name: "Daily",
            cron: "0 9 * * *",
            timezone: "UTC",
            type: "Task",
            firstFire: "-2h",
            template: { title: "Check", due_days: 1, remark: "r" },
          },
        ],
      }),
    );
    expect(
      past.some((i) =>
        i.message.includes('cannot use a past firstFire ("-2h")'),
      ),
    ).toBe(true);

    const future = validateDataPlan(
      solManifest,
      planOf({
        scheduleRules: [
          {
            name: "Daily",
            cron: "0 9 * * *",
            timezone: "UTC",
            type: "Task",
            firstFire: "+2h",
            template: { title: "Check", due_days: 1, remark: "r" },
          },
        ],
      }),
    );
    expect(future).toEqual([]);
  });

  it("rejects undeclared outbound actions in solution automation rules and allows declared ones", () => {
    const rule = {
      name: "Notify",
      trigger: "workflow.transitioned",
      triggerConfig: {},
      actions: [
        { type: "webhook", config: { url: "https://hooks.example.test/a" } },
      ],
    };
    const undeclared = PackManifestSchema.parse({
      id: "sol-hook",
      version: 1,
      title: "Solution Hook",
      vertical: "test",
      mode: "solution",
      outboundActions: [],
    });
    expect(
      validateDataPlan(undeclared, planOf({ automationRules: [rule] })).some(
        (i) => i.message.includes("not declared in manifest.outboundActions"),
      ),
    ).toBe(true);

    const declared = PackManifestSchema.parse({
      id: "sol-hook",
      version: 1,
      title: "Solution Hook",
      vertical: "test",
      mode: "solution",
      outboundActions: [
        { type: "webhook", target: "https://hooks.example.test/a" },
      ],
    });
    expect(
      validateDataPlan(declared, planOf({ automationRules: [rule] })),
    ).toEqual([]);
  });

  it("rejects scheduleRules.template.{assignee,team,service} in solution mode", () => {
    const solManifest = PackManifestSchema.parse({
      id: "sol-sched-refs",
      version: 1,
      title: "Solution Sched Refs",
      vertical: "test",
      mode: "solution",
    });
    const out = validateDataPlan(
      solManifest,
      planOf({
        scheduleRules: [
          {
            name: "Daily",
            cron: "0 9 * * *",
            timezone: "UTC",
            type: "Task",
            template: {
              title: "Check",
              due_days: 1,
              remark: "r",
              assignee: "lead",
              team: "Ops",
              service: "Svc",
            },
          },
        ],
      }),
    ).map((i) => i.path);

    expect(out).toContain("scheduleRules.0.template.assignee");
    expect(out).toContain("scheduleRules.0.template.team");
    expect(out).toContain("scheduleRules.0.template.service");
  });

  it("checks non-config.url outbound action payloads (config.webhookUrl and top-level url)", () => {
    const solManifest = PackManifestSchema.parse({
      id: "sol-hook-shapes",
      version: 1,
      title: "Solution Hook Shapes",
      vertical: "test",
      mode: "solution",
      outboundActions: [
        { type: "webhook", target: "https://allowed.example.test/ok" },
      ],
    });
    const out = validateDataPlan(
      solManifest,
      planOf({
        automationRules: [
          {
            name: "WebhookUrl",
            trigger: "workflow.transitioned",
            triggerConfig: {},
            actions: [
              {
                type: "webhook",
                config: { webhookUrl: "https://blocked.example.test/a" },
              },
              {
                type: "http.post",
                url: "https://blocked.example.test/b",
              },
            ],
          },
        ],
      }),
    ).map((i) => i.message);

    expect(out).toEqual([
      'outbound action "webhook" (https://blocked.example.test/a) is not declared in manifest.outboundActions',
      'outbound action "http.post" (https://blocked.example.test/b) is not declared in manifest.outboundActions',
    ]);
  });

  it("catches undeclared outbound type in nested jsonb_build_object SQL", () => {
    const issues = lintPackFiles(
      [
        {
          path: "config/001_nested.sql",
          text: "INSERT INTO automation_rules (actions) VALUES (jsonb_build_array(jsonb_build_object('config', jsonb_build_object('a', 1), 'type', 'webhook')));",
        },
      ],
      [],
      { mode: "solution", outboundActions: [] },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain(
      'undeclared outbound action "webhook" in solution pack SQL',
    );
  });

  it.each([
    [
      "a dollar-quoted string",
      "jsonb_build_object('note', $$ closes ) early $$, 'type', 'webhook')",
    ],
    [
      "a tagged dollar-quoted string",
      "jsonb_build_object('note', $body$ ) and $$ ) $body$, 'type', 'webhook')",
    ],
    [
      "a line comment",
      "jsonb_build_object('note', 'x' -- closes ) early\n, 'type', 'webhook')",
    ],
    [
      "an E'...' string with a backslash-escaped quote",
      "jsonb_build_object('note', E'it\\'s ) early', 'type', 'webhook')",
    ],
    [
      "a plain string after a non-ASCII identifier ending in e",
      "jsonb_build_object('a', üe'b\\', ')', 'type', 'webhook')",
    ],
    [
      "a double-quoted identifier",
      "jsonb_build_object('note', \"a)b\", 'type', 'webhook')",
    ],
    [
      "a nested block comment",
      "jsonb_build_object('note', 'x' /* ) /* ) */ ) */, 'type', 'webhook')",
    ],
  ])("finds an outbound type after a parenthesis inside %s", (_label, call) => {
    const issues = lintPackFiles(
      [
        {
          path: "config/001_quoted.sql",
          text: `INSERT INTO automation_rules (actions) VALUES (jsonb_build_array(${call}));`,
        },
      ],
      [],
      { mode: "solution", outboundActions: [] },
    );
    expect(issues.map((i) => i.message)).toEqual([
      expect.stringContaining(
        'undeclared outbound action "webhook" in solution pack SQL',
      ),
    ]);
  });

  it("finds an outbound type written as an E'' or N'' string", () => {
    const issues = lintPackFiles(
      [
        {
          path: "config/001_prefixed.sql",
          text: "SELECT jsonb_build_object('type', E'webhook');\nSELECT jsonb_build_object(N'type', N'slack');",
        },
      ],
      [],
      { mode: "solution", outboundActions: [] },
    );
    expect(issues.map((i) => i.message)).toEqual([
      expect.stringContaining('undeclared outbound action "webhook"'),
      expect.stringContaining('undeclared outbound action "slack"'),
    ]);
  });

  it("allows a transaction-scoped advisory lock in config SQL", () => {
    const issues = lintPackFiles(
      [
        {
          path: "config/001_lock.sql",
          text: "SELECT pg_advisory_xact_lock(42);",
        },
      ],
      [],
      { mode: "solution", outboundActions: [] },
    );
    expect(issues).toEqual([]);
  });

  it("does not treat a positional parameter or an identifier with $ as a dollar quote", () => {
    const issues = lintPackFiles(
      [
        {
          path: "config/001_params.sql",
          text: "SELECT jsonb_build_object('n', $1, 'm', col$x, 'type', 'webhook');",
        },
      ],
      [],
      { mode: "solution", outboundActions: [] },
    );
    expect(issues).toHaveLength(1);
  });

  it("rejects undeclared dispatch_severity_notification in solution mode", () => {
    const solManifest = PackManifestSchema.parse({
      id: "sol-sev",
      version: 1,
      title: "Solution Severity",
      vertical: "test",
      mode: "solution",
      outboundActions: [],
    });
    const out = validateDataPlan(
      solManifest,
      planOf({
        automationRules: [
          {
            name: "Escalate",
            trigger: "workflow.transitioned",
            triggerConfig: {},
            actions: [
              {
                type: "dispatch_severity_notification",
                config: { instanceId: "abc" },
              },
            ],
          },
        ],
      }),
    ).map((i) => i.message);

    expect(out).toEqual([
      'outbound action "dispatch_severity_notification" is not declared in manifest.outboundActions',
    ]);
  });

  it('rejects wildcard "*" in outboundActions and does not authorize arbitrary targets', () => {
    const solManifest = PackManifestSchema.parse({
      id: "sol-wildcard",
      version: 1,
      title: "Solution Wildcard",
      vertical: "test",
      mode: "solution",
      outboundActions: [{ type: "webhook", target: "*" }],
    });
    const out = validateDataPlan(
      solManifest,
      planOf({
        automationRules: [
          {
            name: "Hook",
            trigger: "workflow.transitioned",
            triggerConfig: {},
            actions: [
              {
                type: "webhook",
                config: { url: "https://any.example.test/hook" },
              },
            ],
          },
        ],
      }),
    );

    expect(
      out.some(
        (i) =>
          i.path === "outboundActions.0" &&
          i.message.includes('wildcard "*" is not allowed'),
      ),
    ).toBe(true);
    expect(
      out.some((i) =>
        i.message.includes(
          'outbound action "webhook" (https://any.example.test/hook) is not declared in manifest.outboundActions',
        ),
      ),
    ).toBe(true);
  });
});
