import { fetchWithAuth, API_URL } from "./api.js";

const PAGE_SIZE = 100;

/**
 * Reads every page of a cursor-paged admin list (`data` + `meta.nextCursor`). These endpoints
 * return the oldest rows first, so reading only the first page hides the newest ones.
 */
export async function fetchAllPages<T extends { id: string }>(
  path: string,
): Promise<T[]> {
  // Keyed by id: if the cursor row is deleted between two pages the API starts over from the top.
  const rows = new Map<string, T>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (cursor) params.set("cursor", cursor);
    const page = (await fetchWithAuth(
      `${API_URL}${path}?${params.toString()}`,
    )) as { data: T[]; meta?: { nextCursor?: string | null } };
    for (const row of page.data) rows.set(row.id, row);
    cursor = page.meta?.nextCursor ?? null;
    // Without this, a server that hands out the same page again would be asked forever.
    if (cursor && seen.has(cursor)) {
      throw new Error(`Paging ${path} makes no progress`);
    }
    if (cursor) seen.add(cursor);
  } while (cursor);
  return [...rows.values()];
}
