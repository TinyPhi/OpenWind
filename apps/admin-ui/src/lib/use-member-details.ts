import { useEffect, useState } from "react";
import { API_URL, fetchWithAuth } from "./api.js";

export interface UseMemberDetailsVisibleOptions {
  enabled?: boolean;
}

/**
 * Whether plain users may see other members' details (#1687). True until the setting says otherwise;
 * the API enforces it, so this only decides what the screen offers.
 */
export function useMemberDetailsVisible(
  options?: UseMemberDetailsVisibleOptions,
): boolean {
  const enabled = options?.enabled ?? true;
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchWithAuth(`${API_URL}/admin/tenant-settings`, {}, { optional: true })
      .then((res) => {
        const data = (
          res as { data?: { memberDetailsVisible?: unknown } } | undefined
        )?.data;
        if (!cancelled) setVisible(data?.memberDetailsVisible !== false);
      })
      .catch(() => {
        // Keep the default: the API still withholds the details if the setting is off.
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return visible;
}
