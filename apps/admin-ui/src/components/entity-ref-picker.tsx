import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchWithAuth, API_URL } from "../lib/api.js";
import { useEntityTypes } from "../entity-type-context.js";
import { useOutsideClick } from "../hooks/use-outside-click.js";
import { useDebouncedCallback } from "../hooks/use-debounce.js";

/**
 * Searchable single-entity picker for `entity_ref` fields (#197). Entity
 * instances have no universal display field, so labels fall back through a
 * short list of common naming fields before showing a truncated id.
 */

type SearchResultInstance = {
  id: string;
  fields: Record<string, unknown>;
};

const LABEL_FIELD_CANDIDATES = ["title", "name", "subject", "label"];

function labelFor(instance: SearchResultInstance): string {
  for (const key of LABEL_FIELD_CANDIDATES) {
    const v = instance.fields[key];
    if (typeof v === "string" && v.trim() !== "") return v;
  }
  return `#${instance.id.slice(0, 8)}`;
}

export interface EntityRefPickerProps {
  targetEntityTypeName: string;
  value: string | null;
  onChange: (entityId: string | null) => void;
  classPrefix?: "portal" | "form";
  disabled?: boolean;
}

export function EntityRefPicker({
  targetEntityTypeName,
  value,
  onChange,
  classPrefix = "form",
  disabled,
}: EntityRefPickerProps): React.ReactElement {
  const { t } = useTranslation();
  const { entityTypes } = useEntityTypes();
  const targetType = entityTypes.find((t) => t.name === targetEntityTypeName);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResultInstance[]>([]);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const debouncedSearch = useDebouncedCallback(
    (searchQuery: string, typeId: string): void => {
      setLoading(true);
      fetchWithAuth(
        `${API_URL}/entities/search?type=${typeId}&q=${encodeURIComponent(searchQuery)}&limit=10`,
      )
        .then((res) => {
          const page = (res as { data: { data: SearchResultInstance[] } }).data;
          setResults(page.data);
        })
        .catch(() => setResults([]))
        .finally(() => setLoading(false));
    },
    250,
  );

  useEffect(() => {
    if (!value) {
      setSelectedLabel(null);
      return;
    }
    let cancelled = false;
    void fetchWithAuth(`${API_URL}/entities/${value}`)
      .then((res) => {
        if (cancelled) return;
        const instance = (res as { data: SearchResultInstance }).data;
        setSelectedLabel(labelFor(instance));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [value]);

  useOutsideClick(containerRef, () => {
    if (open) setOpen(false);
  });

  function handleQueryChange(next: string): void {
    setQuery(next);
    if (!targetType || next.trim().length === 0) {
      debouncedSearch.cancel();
      setResults([]);
      return;
    }
    debouncedSearch(next, targetType.id);
  }

  function select(instance: SearchResultInstance | null): void {
    debouncedSearch.cancel();
    onChange(instance?.id ?? null);
    setSelectedLabel(instance ? labelFor(instance) : null);
    setOpen(false);
    setQuery("");
    setResults([]);
  }

  if (!targetType) {
    return (
      <input
        className={`${classPrefix}-input`}
        type="text"
        disabled
        value={t("fieldInput.unknownEntityType", {
          type: targetEntityTypeName,
          defaultValue: `Unknown entity type: ${targetEntityTypeName}`,
        })}
      />
    );
  }

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <button
        type="button"
        className={`${classPrefix}-input`}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        style={{ textAlign: "left", cursor: "pointer" }}
      >
        {value
          ? (selectedLabel ?? `#${value.slice(0, 8)}`)
          : t("fieldInput.select")}
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            zIndex: 20,
            background: "var(--bg-secondary, hsl(222, 15%, 18%))",
            border: "1px solid var(--border-color, hsla(222, 12%, 40%, 0.35))",
            borderRadius: "var(--radius-sm, 6px)",
            marginTop: 4,
            maxHeight: 280,
            overflowY: "auto",
            boxShadow: "var(--shadow-md, 0 8px 24px rgba(0,0,0,0.5))",
          }}
        >
          <input
            autoFocus
            className={`${classPrefix}-input`}
            style={{ margin: 8, width: "calc(100% - 16px)" }}
            placeholder={t("fieldInput.searchEntitiesPlaceholder", {
              plural: targetType.plural.toLowerCase(),
              defaultValue: `Search ${targetType.plural.toLowerCase()}…`,
            })}
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
          />
          <button
            type="button"
            style={{
              display: "block",
              width: "100%",
              textAlign: "left",
              padding: "8px 12px",
              background: "none",
              border: "none",
              cursor: "pointer",
              color: "var(--text-muted, hsl(222, 8%, 56%))",
            }}
            onClick={() => select(null)}
          >
            {t("fieldInput.clear")}
          </button>
          {loading && (
            <div style={{ padding: "8px 12px", color: "var(--text-muted)" }}>
              {t("fieldInput.searching")}
            </div>
          )}
          {!loading && query.trim() !== "" && results.length === 0 && (
            <div style={{ padding: "8px 12px", color: "var(--text-muted)" }}>
              {t("fieldInput.noMatches")}
            </div>
          )}
          {!loading &&
            results.map((r) => (
              <button
                key={r.id}
                type="button"
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  padding: "8px 12px",
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                }}
                onClick={() => select(r)}
              >
                {labelFor(r)}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
