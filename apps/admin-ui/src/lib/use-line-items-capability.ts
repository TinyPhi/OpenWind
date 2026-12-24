import { useEffect, useState } from "react";
import { API_URL, fetchWithAuth } from "./api.js";

/** The tenant's line-items capability from the settings response; anything unexpected reads as off. */
export function readLineItemsCapability(res: unknown): boolean {
  const data = (
    res as
      | { data?: { capabilities?: { lineItems?: unknown } } }
      | null
      | undefined
  )?.data;
  return data?.capabilities?.lineItems === true;
}

/**
 * Whether the entity-type page offers the line-items field type and its builder: only for a tenant platform
 * staff have switched it on for (ADR-030 Decision 7). Off while loading and when the read fails, so a slow or
 * failed read never offers a type the engine would refuse.
 */
export function useLineItemsCapability(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchWithAuth(`${API_URL}/admin/tenant-settings`, {}, { optional: true })
      .then((res) => {
        if (!cancelled) setEnabled(readLineItemsCapability(res));
      })
      .catch(() => {
        if (!cancelled) setEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return enabled;
}
