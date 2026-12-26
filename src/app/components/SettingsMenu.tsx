"use client";

import React, { useState } from "react";
import { Settings, Check } from "lucide-react";
import { useTheme } from "./theme";
import ThemePicker from "./ThemePicker";
import { MuteToggle } from "./RewardLayer";
import CharacterMotionToggle from "./CharacterMotionToggle";

/** Appearance popover shared by any surface that mounts the settings menu. */
export default function SettingsMenu() {
  const { showSeconds, update } = useTheme();
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={`p-2 r-md transition-colors ${open ? "bg-acc/15 text-acc" : "text-ink3 hover:text-ink hover:bg-[var(--chip-hover)]"}`}
        title="Appearance settings"
        aria-label="Appearance settings"
        aria-expanded={open}
      >
        <Settings className="w-4 h-4" />
      </button>

      {open && (
        <>
          <button className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} aria-label="Close appearance settings" />
          <div className="absolute right-0 top-11 z-50 w-[min(26rem,calc(100vw-2rem))] glass r-xl p-4 shadow-[0_20px_60px_rgba(0,0,0,0.24)]">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="font-display text-base font-bold text-ink">Choose a look</h2>
              <span className="text-xs text-ink3">21 themes</span>
            </div>
            <ThemePicker />
            <div className="mt-3 space-y-1 border-t border-line pt-2">
              <button
                type="button"
                onClick={() => update({ showSeconds: !showSeconds })}
                className="w-full flex items-center justify-between px-2 py-2 r-md hover:bg-[var(--chip-hover)] transition-colors"
              >
                <span className="text-sm text-ink2">Clock seconds</span>
                <span className={`w-5 h-5 r-md border flex items-center justify-center ${showSeconds ? "grad-primary border-transparent" : "border-line"}`}>
                  {showSeconds && <Check className="w-3.5 h-3.5 text-white" />}
                </span>
              </button>
              <div className="w-full flex items-center justify-between px-2 py-1">
                <span className="text-sm text-ink2">Reward sounds</span>
                <MuteToggle />
              </div>
              <CharacterMotionToggle />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
