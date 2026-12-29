"use client";

import TrainingMascot from "./TrainingMascot";
import { THEME_CATALOG, useTheme } from "./theme";

export default function ThemePicker({ className = "" }: { className?: string }) {
  const { skin, mascotStyle, update } = useTheme();

  return (
    <>
      <fieldset className="karma-mascot-selector">
        <legend>Mascot style</legend>
        <div className="karma-mascot-options">
          {(["gym", "normal"] as const).map(style => <button key={style} type="button"
            aria-pressed={mascotStyle === style} onClick={() => update({ mascotStyle: style })}>
            {style === "gym" ? <TrainingMascot pose="working" /> : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/mascots/themes/${skin}/scout.svg`} alt="" width="42" height="42" />
            )}
            <span><strong>{style === "gym" ? "Gym" : "Normal"}</strong>
              <small>{style === "gym" ? "Training circuit" : "Classic companions"}</small></span>
          </button>)}
        </div>
      </fieldset>
    <div className={`theme-picker ${className}`} role="group" aria-label="Choose a theme">
      {THEME_CATALOG.map((theme, index) => (
        <button
          key={theme.id}
          type="button"
          className="theme-choice"
          aria-label={`${theme.name}, ${theme.mode} theme`}
          aria-pressed={skin === theme.id}
          onClick={() => update({ skin: theme.id, showWallpaper: true })}
        >
          <span className="theme-choice-scene" aria-hidden="true" style={{ backgroundImage: `linear-gradient(90deg, ${theme.background}2b, ${theme.background}22), url("${theme.scene}")` }}>
            <i style={{ backgroundColor: theme.surface }} /><i style={{ backgroundColor: theme.accent }} /><i style={{ backgroundColor: theme.highlight }} />
            {mascotStyle === "gym" ? <TrainingMascot pose="welcome" /> : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/mascots/themes/${theme.id}/skar.svg`} alt="" loading={index === 0 ? "eager" : "lazy"} />
            )}
          </span>
          <span className="theme-choice-copy">
            <span className="theme-choice-name">{theme.name}</span>
            <span className="theme-choice-mode">{theme.mode === "light" ? "Light" : "Dark"}</span>
          </span>
          <span className="theme-choice-check" aria-hidden="true">{skin === theme.id ? "✓" : ""}</span>
        </button>
      ))}
    </div>
    </>
  );
}
