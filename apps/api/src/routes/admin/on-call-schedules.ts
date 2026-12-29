/**
 * Admin On-Call Schedules CRUD + snapshot — docs/specs/oncall-routing.md
 * T9, T10, R5-R7.
 *
 * Read (GET) allows agent + admin. Write (POST/PATCH/DELETE) is admin-only.
 * team_id/primary_user_id/backup_user_id/escalation_manager_user_id have no
 * DB FK -- app-layer cross-tenant validation via packages/teams' shared
 * helper (R1d/T44). team_id is validated against `teams`; user ids are
 * validated by resolving against the `tenant_users` shadow table, same
 * approach as packages/entity-engine's validateUserRefs (a user id with no
 * tenant_users row is treated as non-existent at the application layer --
 * this schema has no separate "deactivated user" signal beyond that, so
 * R6's "referenced_user_deleted" distinction is approximated as "no
 * tenant_users row found", not a true deactivation flag).
 *
 * Before each write opens its transaction, checkPickedPeople confirms every
 * picked person holds an on-call role in the live Zitadel org (the same roles
 * GET /admin/members lists) and records any of them who hasn't signed in yet,
 * since tenant_users only fills on first sign-in. Anyone else gets a 422; a
 * failed Zitadel lookup a 503.
 */

import { Hono } from "hono";
import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { and, eq, gt, or, inArray, isNull, lte, gte, asc } from "drizzle-orm";
import type { AuthContext } from "@platform/auth";
import { requireAuth, requireRole } from "@platform/auth";
import {
  db,
  withTenantContext,
  onCallSchedules,
  teams,
  teamMembers,
  onCallRotations,
  tenantUsers,
} from "@platform/db";
import type { DbOrTx } from "@platform/db";
import {
  validateCrossTenantRefs,
  lookupValidIdsInTable,
  classifyOncallUser,
  loadTeamMemberIds,
  ROTATION_MIN_CYCLE_DAYS,
  ROTATION_MAX_CYCLE_DAYS,
  OnCallLabelSchema,
  type FieldError,
  type CrossTenantRefCheck,
} from "@platform/teams";
import { writeAuditEntry } from "@platform/audit";
import {
  alignRotationCursor,
  releaseUpcomingWindows,
  releaseWindowsAfter,
} from "../../lib/rotation-windows.js";
import { logger } from "@platform/logger";
import {
  checkPeopleAreOnCall,
  peopleCheckResponse,
  type PeopleCheck,
} from "../../lib/oncall-people.js";

class ScheduleNotFoundError extends Error {}

type Vars = { Variables: { auth: AuthContext } };

const router = new Hono<Vars>();

router.use("*", requireAuth(db));

const ScheduleIdParamSchema = z.object({ id: z.guid() });

const ListSchedulesQuerySchema = z.object({
  teamId: z.guid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.guid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const CreateScheduleSchema = z
  .object({
    teamId: z.guid(),
    label: OnCallLabelSchema,
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    primaryUserId: z.string().min(1),
    backupUserId: z.string().min(1).optional(),
    escalationManagerUserId: z.string().min(1).optional(),
    // Repeat the roster: later windows are made by the rotation worker, each cycleDays long
    // (docs/specs/oncall-team-rotation.md R4).
    repeat: z
      .object({
        cycleDays: z
          .number()
          .int()
          .min(ROTATION_MIN_CYCLE_DAYS)
          .max(ROTATION_MAX_CYCLE_DAYS),
      })
      .optional(),
  })
  .refine((v) => v.startsAt < v.endsAt, {
    message: "startsAt must be before endsAt",
    path: ["endsAt"],
  });

const UpdateScheduleSchema = z
  .object({
    label: OnCallLabelSchema.optional(),
    startsAt: z.coerce.date().optional(),
    endsAt: z.coerce.date().optional(),
    primaryUserId: z.string().min(1).optional(),
    // null takes the person off this window; leaving the field out keeps them.
    backupUserId: z.string().min(1).nullable().optional(),
    escalationManagerUserId: z.string().min(1).nullable().optional(),
    rotationStatus: z.enum(["active", "stopped"]).optional(),
  })
  .refine((v) => !(v.startsAt && v.endsAt) || v.startsAt < v.endsAt, {
    message: "startsAt must be before endsAt",
    path: ["endsAt"],
  });

function isExclusionViolation(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    "cause" in err &&
    err.cause &&
    typeof err.cause === "object" &&
    "code" in err.cause &&
    err.cause.code === "23P01",
  );
}

function checkPickedPeople(
  auth: AuthContext,
  input: {
    primaryUserId?: string | undefined;
    backupUserId?: string | null | undefined;
    escalationManagerUserId?: string | null | undefined;
  },
): Promise<PeopleCheck> {
  const picks = (
    [
      ["primaryUserId", input.primaryUserId],
      ["backupUserId", input.backupUserId],
      ["escalationManagerUserId", input.escalationManagerUserId],
    ] as const
  )
    .filter((p): p is readonly [(typeof p)[0], string] => !!p[1])
    .map(([field, userId]) => ({ field, userId }));
  return checkPeopleAreOnCall(auth, picks);
}

// Runs under the caller's withTenantContext tx (not the raw db client) so
// these lookups are defended by RLS as a second layer, not just the
// explicit tenantId filters already applied (PR #583-series review: an
// app-layer-only check with no RLS backstop is one accidental edit away
// from a cross-tenant leak).
async function validateScheduleRefs(
  tx: DbOrTx,
  tenantId: string,
  input: {
    teamId?: string | undefined;
    primaryUserId?: string | undefined;
    backupUserId?: string | null | undefined;
    escalationManagerUserId?: string | null | undefined;
  },
): Promise<{ field: string; message: string }[]> {
  const errors: { field: string; message: string }[] = [];

  if (input.teamId) {
    const lookup = lookupValidIdsInTable(
      tx,
      teams,
      teams.id,
      teams.tenantId,
      teams.deletedAt,
      tenantId,
    );
    const teamErrors = await validateCrossTenantRefs(
      [{ fieldName: "teamId", refId: input.teamId }],
      lookup,
    );
    errors.push(
      ...teamErrors.map((e: FieldError) => ({
        field: e.field,
        message: e.message,
      })),
    );
  }

  const userRefs: CrossTenantRefCheck[] = [];
  if (input.primaryUserId) {
    userRefs.push({ fieldName: "primaryUserId", refId: input.primaryUserId });
  }
  if (input.backupUserId) {
    userRefs.push({ fieldName: "backupUserId", refId: input.backupUserId });
  }
  if (input.escalationManagerUserId) {
    userRefs.push({
      fieldName: "escalationManagerUserId",
      refId: input.escalationManagerUserId,
    });
  }
  if (userRefs.length > 0) {
    // Scoped to the 1-3 specific user ids being validated, not a full
    // tenant_users table scan (PR #590 review, B4).
    const userLookup = lookupValidIdsInTable(
      tx,
      tenantUsers,
      tenantUsers.userId,
      tenantUsers.tenantId,
      undefined, // tenant_users has no soft-delete column
      tenantId,
    );
    const userErrors = await validateCrossTenantRefs(userRefs, userLookup);
    errors.push(
      ...userErrors.map((e: FieldError) => ({
        field: e.field,
        message: e.message,
      })),
    );
  }

  return errors;
}

const NOT_TEAM_MEMBER_MESSAGE =
  "This person isn't a member of the selected team";

// Roles being set must be held by members of the team (oncall-team-rotation
// R3). Only changed roles are checked, so an old window that still names a
// former member stays editable. A team with no members keeps the old
// any-eligible-user behaviour.
async function validateTeamMembership(
  tx: DbOrTx,
  tenantId: string,
  teamId: string,
  changed: { field: string; userId: string | null | undefined }[],
): Promise<{ field: string; message: string }[]> {
  const picks = changed.filter(
    (p): p is { field: string; userId: string } => !!p.userId,
  );
  if (picks.length === 0) return [];
  const members = await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(
      and(eq(teamMembers.tenantId, tenantId), eq(teamMembers.teamId, teamId)),
    );
  if (members.length === 0) return [];
  const memberIds = new Set(members.map((m) => m.userId));
  return picks
    .filter((p) => !memberIds.has(p.userId))
    .map((p) => ({ field: p.field, message: NOT_TEAM_MEMBER_MESSAGE }));
}

// GET /admin/on-call-schedules
router.get(
  "/",
  requireRole("agent", "admin"),
  zValidator("query", ListSchedulesQuerySchema),
  async (c) => {
    const auth = c.get("auth");
    const { teamId, from, to, cursor, limit } = c.req.valid("query");

    try {
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        const conditions = [
          eq(onCallSchedules.tenantId, auth.tenantId),
          isNull(onCallSchedules.deletedAt),
        ];
        if (teamId) conditions.push(eq(onCallSchedules.teamId, teamId));
        // Overlap, not containment: a schedule belongs to the queried window
        // if it starts before the window ends and ends after the window
        // starts. The previous startsAt>=from && endsAt<=to check required
        // the whole schedule to fit inside [from, to], so a schedule
        // extending even a minute past the window's edge (routine for a
        // week-long schedule against a calendar week boundary) silently
        // never appeared in that week's view.
        // Overlap test: startsAt <= to AND endsAt >= from -- each condition
        // reads "backwards" at a glance (the `to` bound checks startsAt, the
        // `from` bound checks endsAt), so spelled out per-line for the next
        // reader who arrives here without the block comment above.
        if (to) conditions.push(lte(onCallSchedules.startsAt, to)); // starts before window closes
        if (from) conditions.push(gte(onCallSchedules.endsAt, from)); // ends after window opens
        if (cursor) {
          const [cursorRow] = await tx
            .select({
              startsAt: onCallSchedules.startsAt,
              id: onCallSchedules.id,
            })
            .from(onCallSchedules)
            .where(
              and(
                eq(onCallSchedules.id, cursor),
                eq(onCallSchedules.tenantId, auth.tenantId),
              ),
            )
            .limit(1);
          if (cursorRow) {
            // id as tiebreaker (PR #590 review, B3) -- two schedules for
            // different teams can share an identical startsAt.
            const cursorCondition = or(
              gt(onCallSchedules.startsAt, cursorRow.startsAt),
              and(
                eq(onCallSchedules.startsAt, cursorRow.startsAt),
                gt(onCallSchedules.id, cursorRow.id),
              ),
            );
            if (cursorCondition) conditions.push(cursorCondition);
          }
        }
        const rows = await tx
          .select()
          .from(onCallSchedules)
          .where(and(...conditions))
          .orderBy(asc(onCallSchedules.startsAt), asc(onCallSchedules.id))
          .limit(limit + 1);

        const hasMore = rows.length > limit;
        const entries = hasMore ? rows.slice(0, limit) : rows;
        const nextCursor =
          hasMore && entries.length > 0
            ? (entries[entries.length - 1]?.id ?? null)
            : null;
        return { entries, nextCursor };
      });

      return c.json({
        data: result.entries,
        meta: {
          hasMore: result.nextCursor !== null,
          nextCursor: result.nextCursor,
        },
      });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId },
        "listOnCallSchedules failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// GET /admin/on-call-schedules/current — active on-call snapshot per team
// (R6). LEFT JOIN so a team with no active schedule still appears with
// oncall: null (not omitted). Soft-deleted teams are excluded entirely.
router.get("/current", requireRole("agent", "admin"), async (c) => {
  const auth = c.get("auth");

  try {
    const now = new Date();
    const rows = await withTenantContext(auth.tenantId, async (tx) => {
      const teamRows = await tx
        .select({ id: teams.id, name: teams.name })
        .from(teams)
        .where(and(eq(teams.tenantId, auth.tenantId), isNull(teams.deletedAt)));

      const activeSchedules = await tx
        .select()
        .from(onCallSchedules)
        .where(
          and(
            eq(onCallSchedules.tenantId, auth.tenantId),
            isNull(onCallSchedules.deletedAt),
            lte(onCallSchedules.startsAt, now),
            gt(onCallSchedules.endsAt, now),
          ),
        );
      const scheduleByTeam = new Map(activeSchedules.map((s) => [s.teamId, s]));

      const allUserIds = new Set<string>();
      for (const s of activeSchedules) {
        allUserIds.add(s.primaryUserId);
        if (s.backupUserId) allUserIds.add(s.backupUserId);
        if (s.escalationManagerUserId)
          allUserIds.add(s.escalationManagerUserId);
      }
      // Scoped to the handful of user ids referenced by active schedules,
      // not a full tenant_users table scan (PR #590 review, G2).
      const userRows =
        allUserIds.size > 0
          ? await tx
              .select({
                userId: tenantUsers.userId,
                displayName: tenantUsers.displayName,
                email: tenantUsers.email,
              })
              .from(tenantUsers)
              .where(
                and(
                  eq(tenantUsers.tenantId, auth.tenantId),
                  inArray(tenantUsers.userId, [...allUserIds]),
                ),
              )
          : [];
      const userDisplayById = new Map(
        userRows.map((u) => [u.userId, u.displayName ?? u.email ?? u.userId]),
      );

      // Shared with packages/automation-engine's resolve_oncall action
      // (@platform/teams' classifyOncallUser) -- one source of truth for
      // what "unresolvable" means (T14b).
      const resolveUser = (
        userId: string | null,
      ): ReturnType<typeof classifyOncallUser> =>
        classifyOncallUser(userId, userDisplayById.get(userId ?? ""));

      return teamRows.map((team) => {
        const schedule = scheduleByTeam.get(team.id);
        if (!schedule) {
          return { teamId: team.id, teamName: team.name, oncall: null };
        }
        return {
          teamId: team.id,
          teamName: team.name,
          oncall: {
            scheduleId: schedule.id,
            primary: resolveUser(schedule.primaryUserId),
            backup: resolveUser(schedule.backupUserId),
            escalationManager: resolveUser(schedule.escalationManagerUserId),
          },
        };
      });
    });

    return c.json({ data: rows });
  } catch (err: unknown) {
    logger.error(
      { err, tenantId: auth.tenantId },
      "getCurrentOnCallSnapshot failed",
    );
    return c.json(
      { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
      500,
    );
  }
});

// GET /admin/on-call-schedules/:id
router.get(
  "/:id",
  requireRole("agent", "admin"),
  zValidator("param", ScheduleIdParamSchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");

    try {
      const [row] = await withTenantContext(auth.tenantId, (tx) =>
        tx
          .select()
          .from(onCallSchedules)
          .where(
            and(
              eq(onCallSchedules.id, id),
              eq(onCallSchedules.tenantId, auth.tenantId),
              isNull(onCallSchedules.deletedAt),
            ),
          )
          .limit(1),
      );

      if (!row) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule not found" },
          404,
        );
      }
      return c.json({ data: row });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, scheduleId: id },
        "getOnCallSchedule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// POST /admin/on-call-schedules
router.post(
  "/",
  requireRole("admin"),
  zValidator("json", CreateScheduleSchema),
  async (c) => {
    const auth = c.get("auth");
    const input = c.req.valid("json");

    try {
      const refused = peopleCheckResponse(
        c,
        await checkPickedPeople(auth, input),
      );
      if (refused) return refused;
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        const refErrors = await validateScheduleRefs(tx, auth.tenantId, input);
        if (refErrors.length === 0) {
          refErrors.push(
            ...(await validateTeamMembership(tx, auth.tenantId, input.teamId, [
              { field: "primaryUserId", userId: input.primaryUserId },
              { field: "backupUserId", userId: input.backupUserId },
              {
                field: "escalationManagerUserId",
                userId: input.escalationManagerUserId,
              },
            ])),
          );
        }
        if (refErrors.length > 0) {
          return { status: "invalid" as const, refErrors };
        }
        let rotationId: string | null = null;
        if (input.repeat) {
          const members = await loadTeamMemberIds(
            tx,
            auth.tenantId,
            input.teamId,
          );
          if (members.length === 0) {
            return {
              status: "invalid" as const,
              refErrors: [
                {
                  field: "repeat",
                  message:
                    "A repeating roster needs a team with at least one member",
                },
              ],
            };
          }
          const [active] = await tx
            .select({ id: onCallRotations.id })
            .from(onCallRotations)
            .where(
              and(
                eq(onCallRotations.tenantId, auth.tenantId),
                eq(onCallRotations.teamId, input.teamId),
                eq(onCallRotations.status, "active"),
              ),
            )
            .limit(1);
          if (active) return { status: "rotation_exists" as const };
          const [rotation] = await tx
            .insert(onCallRotations)
            .values({
              tenantId: auth.tenantId,
              teamId: input.teamId,
              cycleDays: input.repeat.cycleDays,
              nextStartsAt: input.endsAt,
              lastPrimaryUserId: input.primaryUserId,
              lastBackupUserId: input.backupUserId ?? null,
              escalationManagerUserId: input.escalationManagerUserId ?? null,
              createdBy: auth.userId,
            })
            .returning();
          if (!rotation) throw new Error("rotation insert returned no row");
          rotationId = rotation.id;
          await writeAuditEntry(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            actorType: "user",
            resourceType: "on_call_rotation",
            resourceId: rotation.id,
            action: "created",
            afterSnapshot: {
              teamId: rotation.teamId,
              cycleDays: rotation.cycleDays,
              nextStartsAt: rotation.nextStartsAt,
            },
          });
        }
        const [row] = await tx
          .insert(onCallSchedules)
          .values({
            tenantId: auth.tenantId,
            teamId: input.teamId,
            rotationId,
            label: input.label,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            primaryUserId: input.primaryUserId,
            backupUserId: input.backupUserId,
            escalationManagerUserId: input.escalationManagerUserId,
            createdBy: auth.userId,
          })
          .returning();
        if (row) {
          await writeAuditEntry(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            actorType: "user",
            resourceType: "on_call_schedule",
            resourceId: row.id,
            action: "created",
            afterSnapshot: {
              teamId: row.teamId,
              label: row.label,
              startsAt: row.startsAt,
              endsAt: row.endsAt,
              primaryUserId: row.primaryUserId,
              backupUserId: row.backupUserId,
              escalationManagerUserId: row.escalationManagerUserId,
            },
          });
        }
        return { status: "created" as const, row };
      });

      if (result.status === "invalid") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: result.refErrors,
          },
          422,
        );
      }
      if (result.status === "rotation_exists") {
        return c.json(
          {
            error: "CONFLICT",
            message: "This team already has an active rotation",
          },
          409,
        );
      }
      return c.json({ data: result.row }, 201);
    } catch (err: unknown) {
      // The one-active-rotation-per-team index, hit by a concurrent create.
      if (
        err &&
        typeof err === "object" &&
        "cause" in err &&
        err.cause &&
        typeof err.cause === "object" &&
        "code" in err.cause &&
        err.cause.code === "23505"
      ) {
        return c.json(
          {
            error: "CONFLICT",
            message: "This team already has an active rotation",
          },
          409,
        );
      }
      // GIST exclusion constraint violation (R5: overlapping window for the
      // same team + tenant).
      if (isExclusionViolation(err)) {
        return c.json(
          {
            error: "CONFLICT",
            message: "This window overlaps an existing schedule for this team",
          },
          409,
        );
      }
      logger.error(
        { err, tenantId: auth.tenantId },
        "createOnCallSchedule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// PATCH /admin/on-call-schedules/:id — only permitted if starts_at > now()
// (R5: editing an already-started or past window returns 422).
router.patch(
  "/:id",
  requireRole("admin"),
  zValidator("param", ScheduleIdParamSchema),
  zValidator("json", UpdateScheduleSchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const { rotationStatus, ...scheduleInput } = input;

    try {
      const refused = peopleCheckResponse(
        c,
        await checkPickedPeople(auth, scheduleInput),
      );
      if (refused) return refused;
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        const refErrors = await validateScheduleRefs(
          tx,
          auth.tenantId,
          scheduleInput,
        );
        if (refErrors.length > 0) {
          return { status: "invalid" as const, refErrors };
        }
        const [peek] = await tx
          .select()
          .from(onCallSchedules)
          .where(
            and(
              eq(onCallSchedules.id, id),
              eq(onCallSchedules.tenantId, auth.tenantId),
              isNull(onCallSchedules.deletedAt),
            ),
          )
          .limit(1);

        if (!peek) return { status: "not_found" as const };
        if (rotationStatus !== undefined && !peek.rotationId) {
          return { status: "not_a_rotation" as const };
        }

        let existing = peek;
        let lockedRotation: typeof onCallRotations.$inferSelect | undefined;
        if (peek.rotationId) {
          // Same lock, same order as the rotation worker (rotation first, then its windows), so an
          // edit and a generation run cannot interleave.
          const [rot] = await tx
            .select()
            .from(onCallRotations)
            .where(
              and(
                eq(onCallRotations.id, peek.rotationId),
                eq(onCallRotations.tenantId, auth.tenantId),
              ),
            )
            .for("update");
          if (!rot) return { status: "not_found" as const };
          lockedRotation = rot;
          const [locked] = await tx
            .select()
            .from(onCallSchedules)
            .where(
              and(
                eq(onCallSchedules.id, id),
                eq(onCallSchedules.tenantId, auth.tenantId),
                isNull(onCallSchedules.deletedAt),
              ),
            )
            .for("update");
          if (!locked) return { status: "not_found" as const };
          existing = locked;
        }

        if (rotationStatus !== undefined && lockedRotation) {
          const resuming =
            rotationStatus === "active" && lockedRotation.status !== "active";
          if (resuming) {
            const [liveTeam] = await tx
              .select({ id: teams.id })
              .from(teams)
              .where(
                and(
                  eq(teams.id, lockedRotation.teamId),
                  eq(teams.tenantId, auth.tenantId),
                  isNull(teams.deletedAt),
                ),
              )
              .limit(1);
            if (!liveTeam) return { status: "team_deleted" as const };
            const members = await loadTeamMemberIds(
              tx,
              auth.tenantId,
              lockedRotation.teamId,
            );
            if (members.length === 0) return { status: "no_members" as const };
          }
        }

        const now = new Date();
        if (existing.startsAt <= now) {
          // A window running now may only have its label or end changed, and the end must stay in
          // the future: the people and start are already on call.
          const touchesLocked =
            (scheduleInput.startsAt !== undefined &&
              scheduleInput.startsAt.getTime() !==
                existing.startsAt.getTime()) ||
            (scheduleInput.primaryUserId !== undefined &&
              scheduleInput.primaryUserId !== existing.primaryUserId) ||
            (scheduleInput.backupUserId !== undefined &&
              scheduleInput.backupUserId !== existing.backupUserId) ||
            (scheduleInput.escalationManagerUserId !== undefined &&
              scheduleInput.escalationManagerUserId !==
                existing.escalationManagerUserId);
          if (existing.endsAt <= now || touchesLocked) {
            return { status: "already_started" as const };
          }
          if (
            scheduleInput.endsAt !== undefined &&
            scheduleInput.endsAt <= now
          ) {
            return { status: "end_in_past" as const };
          }
        }

        if (
          (scheduleInput.startsAt ?? existing.startsAt) >=
          (scheduleInput.endsAt ?? existing.endsAt)
        ) {
          return { status: "bad_window" as const };
        }

        const memberErrors = await validateTeamMembership(
          tx,
          auth.tenantId,
          existing.teamId,
          [
            {
              field: "primaryUserId",
              userId:
                scheduleInput.primaryUserId !== existing.primaryUserId
                  ? scheduleInput.primaryUserId
                  : undefined,
            },
            {
              field: "backupUserId",
              userId:
                scheduleInput.backupUserId !== existing.backupUserId
                  ? scheduleInput.backupUserId
                  : undefined,
            },
            {
              field: "escalationManagerUserId",
              userId:
                scheduleInput.escalationManagerUserId !==
                existing.escalationManagerUserId
                  ? scheduleInput.escalationManagerUserId
                  : undefined,
            },
          ],
        );
        if (memberErrors.length > 0) {
          return { status: "invalid" as const, refErrors: memberErrors };
        }

        // All validations passed -- now perform writes atomically
        if (rotationStatus !== undefined && lockedRotation) {
          const resuming =
            rotationStatus === "active" && lockedRotation.status !== "active";
          let currentRotation = lockedRotation;
          if (rotationStatus !== lockedRotation.status) {
            const [updatedRotation] = await tx
              .update(onCallRotations)
              .set({
                status: rotationStatus,
                ...(resuming ? { blockedReason: null } : {}),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(onCallRotations.id, lockedRotation.id),
                  eq(onCallRotations.tenantId, auth.tenantId),
                ),
              )
              .returning();
            if (updatedRotation) currentRotation = updatedRotation;

            if (
              rotationStatus === "stopped" &&
              lockedRotation.status === "active"
            ) {
              await releaseUpcomingWindows(
                tx,
                auth.tenantId,
                auth.userId,
                currentRotation,
                { exceptId: id },
              );
            }

            await writeAuditEntry(tx, {
              tenantId: auth.tenantId,
              actorId: auth.userId,
              actorType: "user",
              resourceType: "on_call_rotation",
              resourceId: lockedRotation.id,
              action: "updated",
              beforeSnapshot: {
                status: lockedRotation.status,
                endsOn: lockedRotation.endsOn,
              },
              afterSnapshot: {
                status: currentRotation.status,
                endsOn: currentRotation.endsOn,
              },
            });
          }
        }

        const endChanges =
          scheduleInput.endsAt !== undefined &&
          scheduleInput.endsAt.getTime() !== existing.endsAt.getTime();
        if (existing.rotationId && endChanges) {
          // before the update, so a longer window does not hit the next one's exclusion constraint
          await releaseWindowsAfter(tx, auth.tenantId, auth.userId, existing);
        }

        const [row] = await tx
          .update(onCallSchedules)
          .set({ ...scheduleInput, updatedAt: new Date() })
          .where(
            and(
              eq(onCallSchedules.id, id),
              eq(onCallSchedules.tenantId, auth.tenantId),
              isNull(onCallSchedules.deletedAt),
            ),
          )
          .returning();
        // If the row vanished under mutation, throw to roll back transaction
        if (!row) {
          throw new ScheduleNotFoundError(
            `Schedule ${id} vanished during update`,
          );
        }
        if (row.rotationId && endChanges) {
          await alignRotationCursor(tx, auth.tenantId, auth.userId, row);
        }
        await writeAuditEntry(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          actorType: "user",
          resourceType: "on_call_schedule",
          resourceId: row.id,
          action: "updated",
          beforeSnapshot: {
            label: existing.label,
            startsAt: existing.startsAt,
            endsAt: existing.endsAt,
            primaryUserId: existing.primaryUserId,
            backupUserId: existing.backupUserId,
            escalationManagerUserId: existing.escalationManagerUserId,
          },
          afterSnapshot: {
            label: row.label,
            startsAt: row.startsAt,
            endsAt: row.endsAt,
            primaryUserId: row.primaryUserId,
            backupUserId: row.backupUserId,
            escalationManagerUserId: row.escalationManagerUserId,
          },
        });
        return { status: "updated" as const, row };
      });

      if (result.status === "invalid") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: result.refErrors,
          },
          422,
        );
      }
      if (result.status === "not_found") {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule not found" },
          404,
        );
      }
      if (result.status === "not_a_rotation") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Schedule is not part of a repeating rotation",
          },
          422,
        );
      }
      if (result.status === "team_deleted") {
        return c.json(
          { error: "NOT_FOUND", message: "This team has been deleted" },
          404,
        );
      }
      if (result.status === "no_members") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Cannot resume: this team has no members",
          },
          422,
        );
      }
      if (result.status === "bad_window") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "startsAt must be before endsAt",
            fields: [
              { field: "endsAt", message: "startsAt must be before endsAt" },
            ],
          },
          422,
        );
      }
      if (result.status === "end_in_past") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "A window that is running can only end in the future",
          },
          422,
        );
      }
      if (result.status === "already_started") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message:
              "Only a window that has not started can be changed. A running window can only have its end moved later or earlier (still in the future)",
          },
          422,
        );
      }
      return c.json({ data: result.row });
    } catch (err: unknown) {
      if (err instanceof ScheduleNotFoundError) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule not found" },
          404,
        );
      }
      if (isExclusionViolation(err)) {
        return c.json(
          {
            error: "CONFLICT",
            message: "This window overlaps an existing schedule for this team",
          },
          409,
        );
      }
      logger.error(
        { err, tenantId: auth.tenantId, scheduleId: id },
        "updateOnCallSchedule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// DELETE /admin/on-call-schedules/:id — soft-delete (preserves audit trail
// and historical on-call lookups, per spec §V).
router.delete(
  "/:id",
  requireRole("admin"),
  zValidator("param", ScheduleIdParamSchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");

    try {
      const [row] = await withTenantContext(auth.tenantId, async (tx) => {
        const [before] = await tx
          .select()
          .from(onCallSchedules)
          .where(
            and(
              eq(onCallSchedules.id, id),
              eq(onCallSchedules.tenantId, auth.tenantId),
            ),
          )
          .limit(1);
        const [deleted] = await tx
          .update(onCallSchedules)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(onCallSchedules.id, id),
              eq(onCallSchedules.tenantId, auth.tenantId),
              isNull(onCallSchedules.deletedAt),
            ),
          )
          .returning({ id: onCallSchedules.id });
        if (deleted) {
          await writeAuditEntry(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            actorType: "user",
            resourceType: "on_call_schedule",
            resourceId: deleted.id,
            action: "deleted",
            beforeSnapshot: before
              ? {
                  teamId: before.teamId,
                  label: before.label,
                  startsAt: before.startsAt,
                  endsAt: before.endsAt,
                }
              : null,
          });
        }
        return [deleted] as const;
      });

      if (!row) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule not found" },
          404,
        );
      }
      return c.body(null, 204);
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, scheduleId: id },
        "deleteOnCallSchedule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

export { router as onCallSchedulesRouter };
