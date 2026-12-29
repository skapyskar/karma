"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "./theme";
import TrainingScene, { circuitLabel } from "./TrainingScene";
import TrainingMascot from "./TrainingMascot";
import MascotScene, { characterArtwork, type SceneReaction } from "./MascotScene";

export type ThemeArtworkRole = keyof typeof characterArtwork | "settings-scene";

const reactions: Record<SceneReaction, string> = {
  blink: "You caught them blinking.",
  grump: "Scout was right in the middle of reading that!",
  beat: "Skar found the beat.",
  clock: "Scout timed the team huddle.",
};
const keyboardReactions = {
  "today-skar": ["blink", "grump"],
  "focus-skar": ["beat", "blink"],
  "fam-skar": ["clock", "blink"],
} as const;

export default function ThemeArtwork({
  role, className = "", alt = "", interactive = false, onReaction,
}: {
  role: ThemeArtworkRole;
  className?: string;
  alt?: string;
  interactive?: boolean;
  onReaction?: (message: string) => void;
}) {
  const { skin, mascotStyle } = useTheme();
  const gym = mascotStyle === "gym";
  const lines = gym ? { blink: "One more rep. Nice form!", grump: "Scout finished the press!", beat: "Skar found the training beat.", clock: "The team finished another round." } : reactions;
  const [reaction, setReaction] = useState<SceneReaction | null>(null);
  const [replay, setReplay] = useState(0);
  const keyboardIndex = useRef(0);
  const reactionTimeout = useRef<number | null>(null);
  const character = role !== "settings-scene" ? characterArtwork[role] : undefined;
  const src = character?.src ?? `/mascots/themes/${skin}/skar.svg`;

  useEffect(() => () => {
    if (reactionTimeout.current !== null) window.clearTimeout(reactionTimeout.current);
  }, []);

  function react(action: SceneReaction) {
    setReaction(action);
    setReplay(count => count + 1);
    onReaction?.(lines[action]);
    if (reactionTimeout.current !== null) window.clearTimeout(reactionTimeout.current);
    reactionTimeout.current = window.setTimeout(() => {
      setReaction(null);
      onReaction?.("");
    }, 1900);
  }

  if (interactive && role !== "settings-scene") {
    return <button type="button"
      className={`field-theme-art field-theme-characters field-art-button ${className}`}
      aria-label={`${gym ? circuitLabel(role) : (alt || "Karma characters")}. Activate to see them react.`}
      onClick={() => {
        const choices = keyboardReactions[role];
        react(choices[keyboardIndex.current++ % choices.length]);
      }}>
      {gym ? <TrainingScene role={role} className="field-mascot-frame" interactive reaction={reaction} replay={replay} onTap={react} />
        : <MascotScene role={role} reaction={reaction} replay={replay} onTap={react} />}
      {reaction && <span key={replay} aria-hidden="true" className="field-mascot-sparkle" />}
      <span className="sr-only" role="status">{reaction ? lines[reaction] : ""}</span>
    </button>;
  }

  if (gym) return role === "settings-scene"
    ? <TrainingMascot pose="welcome" className={`field-theme-art ${className}`} alt={alt} />
    : <TrainingScene role={role} className={`field-theme-art field-theme-characters ${className}`} />;

  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} className={`field-theme-art ${character ? "field-theme-characters" : ""} ${className}`}
    width={character?.width ?? 188} height={character?.height ?? 132} alt={alt}
    aria-hidden={!alt || undefined} decoding="async" loading="eager" />;
}
