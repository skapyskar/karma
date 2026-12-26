"use client";

import { Sparkles } from "lucide-react";
import { useTheme } from "./theme";

export default function CharacterMotionToggle({ compact = false }: { compact?: boolean }) {
  const { animateCharacters, update } = useTheme();
  return <button type="button" role="switch" aria-checked={animateCharacters}
    onClick={() => update({ animateCharacters: !animateCharacters })}
    className="w-full flex items-center justify-between gap-4 px-2 py-2 r-md hover:bg-[var(--chip-hover)] transition-colors text-left">
    <span className="flex min-w-0 items-center gap-2 text-sm text-ink2"><Sparkles className="w-4 h-4 shrink-0 text-acc" />
      <span className="min-w-0">Character animations{compact && <small className="block text-[11px] text-ink3">Reduce motion on slower devices</small>}</span>
    </span>
    <span aria-hidden="true" className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${animateCharacters ? "bg-acc" : "bg-line"}`}>
      <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-transform ${animateCharacters ? "translate-x-4" : "translate-x-0.5"}`} />
    </span>
  </button>;
}
