import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  entityTypes,
  modules,
  withTenantContext,
  workflows,
  workflowTransitions,
} from "@platform/db";
import { logger } from "@platform/logger";
import {
  holderCount,
  loadRoleDirectory,
  roleStatus,
  type RoleStatus,
} from "./project-role-check.js";

/**
 * ADR-030 Decisions 4 and 5: the roles a tenant's workflows use, derived from the installed configuration
 * (not from a declaration, so it also catches a typo in a seed), with who in this organisation holds each.
 */

export interface RoleUse {
  name: string;
  /** People in the caller's own organisation who hold the role; null when that could not be read in full. */
  holders: number | null;
  status: RoleStatus;
}

export interface WorkflowRoleUse {
  workflowId: string;
  workflowName: string;
  roles: RoleUse[];
}

export interface RolesReport {
  /** False when the project's roles could not be read, so every status is "unverified". */
  verified: boolean;
  workflows: WorkflowRoleUse[];
}

export interface ModuleRolesSummary {
  verified: boolean;
  notDefined: string[];
  heldByNobody: string[];
}

interface WorkflowRoleNames {
  id: string;
  name: string;
  roles: string[];
}

async function readRoleNamesInUse(
  tenantId: string,
  moduleSlug: string | undefined,
): Promise<WorkflowRoleNames[]> {
  let moduleId: string | undefined;
  if (moduleSlug !== undefined) {
    const [found] = await db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.slug, moduleSlug))
      .limit(1);
    if (!found) return [];
    moduleId = found.id;
  }

  return withTenantContext(tenantId, async (tx) => {
    const rows =
      moduleId === undefined
        ? await tx
            .select({ id: workflows.id, name: workflows.name })
            .from(workflows)
            .where(eq(workflows.tenantId, tenantId))
            .orderBy(workflows.name)
        : await tx
            .select({ id: workflows.id, name: workflows.name })
            .from(workflows)
            .innerJoin(entityTypes, eq(workflows.entityTypeId, entityTypes.id))
            .where(
              and(
                eq(workflows.tenantId, tenantId),
                eq(entityTypes.tenantId, tenantId),
                eq(entityTypes.moduleId, moduleId),
              ),
            )
            .orderBy(workflows.name);
    if (rows.length === 0) return [];

    const transitions = await tx
      .select({
        workflowId: workflowTransitions.workflowId,
        allowedRoles: workflowTransitions.allowedRoles,
      })
      .from(workflowTransitions)
      .where(
        and(
          eq(workflowTransitions.tenantId, tenantId),
          inArray(
            workflowTransitions.workflowId,
            rows.map((r) => r.id),
          ),
        ),
      );

    const namesByWorkflow = new Map<string, Set<string>>();
    for (const t of transitions) {
      const names = namesByWorkflow.get(t.workflowId) ?? new Set<string>();
      for (const role of t.allowedRoles) names.add(role);
      namesByWorkflow.set(t.workflowId, names);
    }
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      roles: [...(namesByWorkflow.get(r.id) ?? [])].sort(),
    }));
  });
}

/** `orgId` must come from the caller's token, never from the request, so holders are only ever this organisation's. */
export async function buildRolesReport(
  tenantId: string,
  orgId: string | undefined,
  options?: { moduleSlug?: string },
): Promise<RolesReport> {
  const inUse = await readRoleNamesInUse(tenantId, options?.moduleSlug);
  const anyRole = inUse.some((w) => w.roles.length > 0);
  const dir = anyRole
    ? await loadRoleDirectory(orgId)
    : { defined: null, holders: null };

  return {
    verified: !anyRole || dir.defined !== null,
    workflows: inUse.map((w) => ({
      workflowId: w.id,
      workflowName: w.name,
      roles: w.roles.map((name) => ({
        name,
        holders: holderCount(name, dir),
        status: roleStatus(name, dir),
      })),
    })),
  };
}

const SUMMARY_TIMEOUT_MS = 4000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** What a module install tells the admin about its roles. Never throws: an install is not blocked by roles. */
export async function summarizeModuleRoles(
  tenantId: string,
  orgId: string | undefined,
  moduleSlug: string,
): Promise<ModuleRolesSummary> {
  try {
    // The install has already committed, so a slow identity provider must not hold the response back.
    const report = await withTimeout(
      buildRolesReport(tenantId, orgId, { moduleSlug }),
      SUMMARY_TIMEOUT_MS,
    );
    const roles = report.workflows.flatMap((w) => w.roles);
    const named = (status: RoleStatus): string[] =>
      [
        ...new Set(roles.filter((r) => r.status === status).map((r) => r.name)),
      ].sort();
    return {
      verified: report.verified,
      notDefined: named("not_defined"),
      heldByNobody: named("held_by_nobody"),
    };
  } catch (err) {
    logger.warn(
      { tenantId, moduleSlug, err },
      "Module roles could not be summarised",
    );
    return { verified: false, notDefined: [], heldByNobody: [] };
  }
}
