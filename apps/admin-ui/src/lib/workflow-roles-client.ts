import { API_URL, fetchWithAuth } from "./api.js";

export type RoleStatus =
  | "held"
  | "held_by_nobody"
  | "not_defined"
  | "unverified";

export interface RoleUse {
  name: string;
  holders: number | null;
  status: RoleStatus;
}

export interface WorkflowRoleUse {
  workflowId: string;
  workflowName: string;
  roles: RoleUse[];
}

export interface RolesReport {
  verified: boolean;
  workflows: WorkflowRoleUse[];
}

export async function getWorkflowRoles(): Promise<RolesReport> {
  const res = (await fetchWithAuth(`${API_URL}/admin/workflow-roles`)) as
    | { data?: Partial<RolesReport> }
    | undefined;
  const data = res?.data;
  if (!data || !Array.isArray(data.workflows)) {
    throw new Error("Unexpected response shape from workflow-roles endpoint");
  }
  return { verified: data.verified !== false, workflows: data.workflows };
}

export interface RoleNotice {
  /** False when the identity provider could not be read, so the roles were not checked. */
  verified: boolean;
  /** Defined roles that nobody in the organisation holds yet. */
  heldByNobody: string[];
}

/** What a canvas save says about its roles (`meta.roleCheck`); null when the response carries nothing to show. */
export function roleNoticeFromSave(res: unknown): RoleNotice | null {
  const check = (
    res as {
      meta?: {
        roleCheck?: {
          verified?: boolean;
          warnings?: Array<{ role?: string }>;
        };
      };
    } | null
  )?.meta?.roleCheck;
  if (!check) return null;
  const heldByNobody = (check.warnings ?? [])
    .map((w) => w.role)
    .filter((r): r is string => typeof r === "string");
  if (check.verified !== false && heldByNobody.length === 0) return null;
  return { verified: check.verified !== false, heldByNobody };
}

/** What a module install says about the roles its workflows use (`data.roles`); null when nothing needs saying. */
export function roleNoticeFromInstall(res: unknown): {
  verified: boolean;
  notDefined: string[];
  heldByNobody: string[];
} | null {
  const roles = (
    res as {
      data?: {
        roles?: {
          verified?: boolean;
          notDefined?: string[];
          heldByNobody?: string[];
        };
      };
    } | null
  )?.data?.roles;
  if (!roles) return null;
  const notDefined = roles.notDefined ?? [];
  const heldByNobody = roles.heldByNobody ?? [];
  if (
    roles.verified !== false &&
    notDefined.length === 0 &&
    heldByNobody.length === 0
  ) {
    return null;
  }
  return { verified: roles.verified !== false, notDefined, heldByNobody };
}
