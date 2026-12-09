import { describe, expect, it } from "vitest";
import { expandEntities, PlanExpandError } from "./expand.js";
import { offsetMs } from "./offsets.js";
import { createRng } from "./rng.js";
import { EntityPlanSchema, type EntityPlan } from "./schema.js";

function plan(...items: unknown[]): EntityPlan[] {
  return items.map((i) => EntityPlanSchema.parse(i));
}

describe("createRng", () => {
  it("returns the same sequence for the same seed and a different one for another seed", () => {
    const a = createRng(7);
    const b = createRng(7);
    const c = createRng(8);
    const seqA = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(seqA);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(seqA);
  });

  it("keeps int() inside its inclusive bounds and weighted() inside the list", () => {
    const rng = createRng(1);
    for (let i = 0; i < 200; i++) {
      const n = rng.int(3, 5);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(5);
      expect([0, 1, 2]).toContain(rng.weighted([1, 5, 1]));
    }
  });
});

describe("offsetMs", () => {
  it("converts minutes, hours, days and weeks, with sign", () => {
    expect(offsetMs("+30m")).toBe(30 * 60_000);
    expect(offsetMs("-5h")).toBe(-5 * 3_600_000);
    expect(offsetMs("-14d")).toBe(-14 * 86_400_000);
    expect(offsetMs("+2w")).toBe(14 * 86_400_000);
  });
});

describe("expandEntities", () => {
  it("unrolls count into keyed records and substitutes {n} in titles and fields", () => {
    const out = expandEntities(
      plan({
        key: "round",
        type: "Task",
        count: 3,
        title: "Round {n}",
        fields: { area: "Block {n}" },
      }),
      createRng(1),
    );
    expect(out.map((e) => e.key)).toEqual(["round-1", "round-2", "round-3"]);
    expect(out.map((e) => e.title)).toEqual(["Round 1", "Round 2", "Round 3"]);
    expect(out.map((e) => e.fields["area"])).toEqual([
      "Block 1",
      "Block 2",
      "Block 3",
    ]);
  });

  it("produces identical output for the same seed (spec R2) and different output for another", () => {
    const p = plan({
      key: "r",
      type: "Task",
      count: 30,
      title: { $pick: ["Lift jammed", "Lobby dirty", "Leak"] },
      severity: { $pick: ["low", "high"] },
      created: { $between: ["-40d", "-1d"] },
      due: "+2d",
      paths: [
        { weight: 3, states: ["done"] },
        { weight: 1, states: [] },
      ],
    });
    const a = expandEntities(p, createRng(5));
    expect(expandEntities(p, createRng(5))).toEqual(a);
    expect(expandEntities(p, createRng(6))).not.toEqual(a);
  });

  it("resolves a ref to an earlier key and an @group ref to a member of that group", () => {
    const out = expandEntities(
      plan(
        { key: "area", type: "Area", count: 4, title: "Area {n}" },
        {
          key: "req",
          type: "Task",
          count: 10,
          title: "Req {n}",
          refs: { area: "@area" },
        },
        { key: "one", type: "Task", title: "One", refs: { area: "area-2" } },
      ),
      createRng(2),
    );
    const areaKeys = new Set(["area-1", "area-2", "area-3", "area-4"]);
    for (const e of out.filter((x) => x.key.startsWith("req-"))) {
      expect(areaKeys.has(e.refs["area"] as string)).toBe(true);
    }
    expect(out.find((e) => e.key === "one")?.refs["area"]).toBe("area-2");
  });

  it("throws when a ref points at a key defined later or not at all", () => {
    expect(() =>
      expandEntities(
        plan(
          { key: "a", type: "T", title: "A", refs: { f: "b" } },
          { key: "b", type: "T", title: "B" },
        ),
        createRng(1),
      ),
    ).toThrow(PlanExpandError);
    expect(() =>
      expandEntities(
        plan({ key: "a", type: "T", title: "A", refs: { f: "@nope" } }),
        createRng(1),
      ),
    ).toThrow(/no earlier group/);
  });

  it("rejects a created offset in the future and a non-positive due offset", () => {
    expect(() =>
      expandEntities(
        plan({ key: "a", type: "T", title: "A", created: "+1d" }),
        createRng(1),
      ),
    ).toThrow(/must be in the past/);
    expect(() =>
      expandEntities(
        plan({ key: "a", type: "T", title: "A", due: "-1d" }),
        createRng(1),
      ),
    ).toThrow(/must be after it/);
  });

  it("resolves createdBy from a persona or a generator, and leaves it null when unset", () => {
    const out = expandEntities(
      plan(
        { key: "a", type: "T", title: "A", createdBy: "persona:resident" },
        {
          key: "b",
          type: "T",
          count: 20,
          title: "B {n}",
          createdBy: { $pick: ["persona:r1", "persona:r2"] },
        },
        { key: "c", type: "T", title: "C" },
      ),
      createRng(3),
    );
    expect(out[0]?.createdBy).toBe("persona:resident");
    const picked = new Set(
      out.filter((e) => e.key.startsWith("b-")).map((e) => e.createdBy),
    );
    expect(picked).toEqual(new Set(["persona:r1", "persona:r2"]));
    expect(out.find((e) => e.key === "c")?.createdBy).toBeNull();
  });

  it("defaults severity, remark and assignee, and leaves history unset when created is absent", () => {
    const [e] = expandEntities(
      plan({ key: "a", type: "T", title: "A" }),
      createRng(1),
    );
    expect(e).toMatchObject({
      severity: "medium",
      remark: "Sample record",
      assignee: "auto",
      createdOffsetMs: null,
      dueOffsetMs: null,
      states: [],
    });
  });
});
