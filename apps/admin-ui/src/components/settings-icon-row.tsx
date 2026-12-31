import type React from "react";

/**
 * One row of a settings tab: a tinted icon tile, a title with a one-line hint
 * under it, and an optional control (e.g. a toggle) on the right. Rows are
 * separated by a thin divider; anything passed as `children` sits under the
 * row, indented to line up with the title.
 */

export interface SettingsIconRowProps {
  icon: React.ReactNode;
  /** Tile background; the icon inherits `iconColor`. */
  iconBackground: string;
  iconColor: string;
  /** "round" for status rows such as Activity, "square" for setting rows. */
  iconShape?: "square" | "round";
  title: string;
  hint: React.ReactNode;
  control?: React.ReactNode;
  children?: React.ReactNode;
  /** Drop the divider above this row (the first row of a tab). */
  first?: boolean;
}

export function SettingsIconRow({
  icon,
  iconBackground,
  iconColor,
  iconShape = "square",
  title,
  hint,
  control,
  children,
  first = false,
}: SettingsIconRowProps): React.ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 14,
        padding: "16px 0",
        borderTop: first ? "none" : "1px solid var(--border-color)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <div
          aria-hidden="true"
          style={{
            width: 40,
            height: 40,
            flexShrink: 0,
            borderRadius: iconShape === "round" ? "50%" : 10,
            background: iconBackground,
            color: iconColor,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {icon}
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 2,
            flex: 1,
            minWidth: 0,
          }}
        >
          <span
            style={{
              fontSize: 15,
              fontWeight: 600,
              color: "var(--text-primary)",
            }}
          >
            {title}
          </span>
          <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
            {hint}
          </span>
        </div>
        {control}
      </div>
      {children}
    </div>
  );
}
