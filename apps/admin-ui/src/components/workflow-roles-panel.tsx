import type React from "react";
import { useEffect, useState } from "react";
import { usePermissions } from "@refinedev/core";
import { useTranslation } from "react-i18next";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@platform/ui";
import {
  getWorkflowRoles,
  type RolesReport,
} from "../lib/workflow-roles-client.js";

/**
 * ADR-030 Decision 4: the roles each workflow's transitions name and who holds them, so an admin can see
 * at a glance that a stage no one can act on is unreachable. Admin-only: everyone else renders nothing and
 * never calls the endpoint.
 */
export function WorkflowRolesPanel(): React.ReactElement | null {
  const { t } = useTranslation();
  const { data: roles, isLoading } = usePermissions<string[]>({});
  const isAdmin = !isLoading && roles?.includes("admin") === true;
  const [report, setReport] = useState<RolesReport | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    getWorkflowRoles()
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  if (!isAdmin) return null;

  const rows = (report?.workflows ?? []).filter((w) => w.roles.length > 0);

  return (
    <section
      aria-labelledby="workflow-roles-title"
      style={{ marginBottom: "24px" }}
    >
      <h3 id="workflow-roles-title" style={{ fontSize: "15px", margin: 0 }}>
        {t("workflowRoles.title")}
      </h3>
      <p style={{ fontSize: "13px", color: "var(--text-muted)" }}>
        {t("workflowRoles.description")}
      </p>
      {failed && (
        <div className="alert alert-error">{t("workflowRoles.loadFailed")}</div>
      )}
      {report && !report.verified && (
        <div className="alert alert-warning" role="status">
          {t("workflowRoles.unverified")}
        </div>
      )}
      {report && rows.length === 0 && (
        <p style={{ fontSize: "13px" }}>{t("workflowRoles.empty")}</p>
      )}
      {rows.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("workflowRoles.workflow")}</TableHead>
              <TableHead>{t("workflowRoles.role")}</TableHead>
              <TableHead>{t("workflowRoles.holders")}</TableHead>
              <TableHead>{t("workflowRoles.status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.flatMap((w) =>
              w.roles.map((r, i) => (
                <TableRow key={`${w.workflowId}:${r.name}`}>
                  <TableCell>{i === 0 ? w.workflowName : ""}</TableCell>
                  <TableCell>{r.name}</TableCell>
                  <TableCell>{r.holders ?? "—"}</TableCell>
                  <TableCell>
                    {t(`workflowRoles.statuses.${r.status}`)}
                  </TableCell>
                </TableRow>
              )),
            )}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
