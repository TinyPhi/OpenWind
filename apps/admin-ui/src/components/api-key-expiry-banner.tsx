import type React from "react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { usePermissions } from "@refinedev/core";
import { useTranslation } from "react-i18next";
import { Button } from "@platform/ui";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import {
  EXPIRY_WARNING_DAYS,
  keysExpiringSoon,
  type ApiKeyRow,
} from "../pages/api-keys/status.js";

const MAX_NAMES = 3;

/**
 * Warns tenant admins that an API key is about to stop working. Only admins can list keys, so
 * everyone else renders nothing and never calls the endpoint. A failed load also renders nothing:
 * the banner is a courtesy, not a gate, and the API Keys page reports its own load errors.
 */
export function ApiKeyExpiryBanner(): React.ReactElement | null {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: roles, isLoading } = usePermissions<string[]>({});
  const isAdmin = !isLoading && roles?.includes("admin") === true;
  const [expiring, setExpiring] = useState<ApiKeyRow[]>([]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    fetchWithAuth(
      `${API_URL}/api-keys?expiringWithinDays=${EXPIRY_WARNING_DAYS}`,
      {},
      { optional: true },
    )
      .then((res) => {
        if (cancelled) return;
        const keys = (res as { data?: ApiKeyRow[] } | undefined)?.data ?? [];
        setExpiring(keysExpiringSoon(keys));
      })
      .catch(() => {
        if (!cancelled) setExpiring([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  if (!isAdmin || expiring.length === 0) return null;

  const shown = expiring.slice(0, MAX_NAMES).map((key) => key.name);
  const hidden = expiring.length - shown.length;
  const names =
    hidden > 0
      ? `${shown.join(", ")} ${t("apiKeys.expiryBannerMore", { count: hidden })}`
      : shown.join(", ");

  return (
    <div
      role="status"
      className="alert-warning"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: "12px",
        padding: "10px 16px",
        marginBottom: "16px",
        borderRadius: "var(--radius-md)",
        color: "var(--text-primary)",
        fontSize: "13px",
      }}
    >
      <span>
        {t("apiKeys.expiryBanner", {
          count: expiring.length,
          days: EXPIRY_WARNING_DAYS,
          names,
        })}
      </span>
      <Button variant="secondary" onClick={() => void navigate("/api-keys")}>
        {t("apiKeys.expiryBannerAction")}
      </Button>
    </div>
  );
}
