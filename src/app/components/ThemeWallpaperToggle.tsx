"use client";

import { Image as ImageIcon } from "lucide-react";
import { useTheme } from "./theme";

export default function ThemeWallpaperToggle() {
  const { showWallpaper, update } = useTheme();
  return (
    <button type="button" className="field-wallpaper-toggle" aria-pressed={showWallpaper}
      onClick={() => update({ showWallpaper: !showWallpaper })}>
      <span><ImageIcon size={17} aria-hidden="true" /> Ambient wallpaper</span>
      <i aria-hidden="true" />
    </button>
  );
}
