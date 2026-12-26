"use client";

import React from "react";
import { applyThemeSkin, DEFAULT_SKIN, type Skin } from "../app/components/theme";

/** Small themed canvas for kit consumers and visual previews. */
export function KitSurface({
  skin = DEFAULT_SKIN,
  padding = 24,
  children,
}: {
  skin?: Skin;
  padding?: number;
  children: React.ReactNode;
}) {
  React.useEffect(() => applyThemeSkin(skin), [skin]);

  return (
    <div
      style={{
        background: "var(--base)",
        color: "var(--ink)",
        minHeight: "100vh",
        padding,
        boxSizing: "border-box",
      }}
    >
      {children}
    </div>
  );
}

export default KitSurface;
