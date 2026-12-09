import React, { useEffect, useState } from "react";
import { fetchWithAuth, API_URL } from "../lib/api.js";

// Referenced records keep their id for life, and their title changes rarely, so one lookup per id
// per page session is enough. A failed lookup (not found, no access) is cached too, so a record
// that shows several dead references does not retry on every render.
const titleCache = new Map<string, Promise<string | null>>();

function loadTitle(id: string): Promise<string | null> {
  let pending = titleCache.get(id);
  if (!pending) {
    pending = fetchWithAuth(`${API_URL}/entities/${id}`)
      .then((body) => {
        const title = (body as { data?: { fields?: { title?: unknown } } }).data
          ?.fields?.title;
        return typeof title === "string" && title.trim() !== "" ? title : null;
      })
      .catch(() => null);
    titleCache.set(id, pending);
  }
  return pending;
}

/** Shows the name of the record an `entity_ref` field points at, not its id (the id stays as a tooltip). */
export function EntityRefValue({ id }: { id: string }): React.ReactElement {
  const [title, setTitle] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    void loadTitle(id).then((t) => {
      if (alive) setTitle(t);
    });
    return () => {
      alive = false;
    };
  }, [id]);

  if (title === undefined) return <span className="rcd-muted">…</span>;
  return <span title={id}>{title ?? id}</span>;
}
