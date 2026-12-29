"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import themeData from "./themes.json";

export type Skin = (typeof themeData)[number]["id"];
export type Mode = "dark" | "light";
export type View = "board" | "focus";

export interface ThemePreset {
  id: Skin;
  name: string;
  mode: Mode;
  background: string;
  surface: string;
  accent: string;
  secondary: string;
  highlight: string;
  text: string;
  muted: string;
  border: string;
  scene: string;
  sceneFallback?: string;
}

export const THEME_CATALOG = themeData as ThemePreset[];
export const THEME_IDS = THEME_CATALOG.map(({ id }) => id);
export const DEFAULT_SKIN: Skin = "earthy-minimal-01";
export const SKIN_INFO = Object.fromEntries(
  THEME_CATALOG.map((theme) => [theme.id, {
    label: theme.name,
    blurb: theme.mode === "light" ? "Light palette" : "Dark palette",
    mode: theme.mode,
    accent: theme.accent,
    surface: theme.surface,
    background: theme.background,
  }]),
) as Record<Skin, { label: string; blurb: string; mode: Mode; accent: string; surface: string; background: string }>;

export interface ThemePrefs {
  skin: Skin;
  view: View;
  showSeconds: boolean;
  showWallpaper: boolean;
  animateCharacters: boolean;
  mascotStyle: "gym" | "normal";
}

export const THEME_DEFAULTS: ThemePrefs = {
  skin: DEFAULT_SKIN,
  view: "board",
  showSeconds: true,
  showWallpaper: true,
  animateCharacters: true,
  mascotStyle: "gym",
};

function relativeLuminance(hex: string): number {
  const channels = hex.replace("#", "").match(/.{2}/g)?.map((channel) => parseInt(channel, 16) / 255) ?? [0, 0, 0];
  return channels.map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

const contrastRatio = (first: string, second: string): number => {
  const [lighter, darker] = [relativeLuminance(first), relativeLuminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
};

const nativeTheme = registerPlugin<{ setSystemBars(options: { background: string; light: boolean }): Promise<void> }>("KarmaTheme");
let themeSwitchTimer: number | undefined;

const cssVariables = (theme: ThemePreset, prefs: ThemePrefs) => {
  const action = [theme.mode === "light" ? theme.secondary : theme.accent, theme.secondary, theme.highlight, theme.text]
    .find((candidate) => contrastRatio(candidate, theme.surface) >= 4.5) ?? theme.text;
  const info = contrastRatio(theme.secondary, theme.surface) >= 4.5 ? theme.secondary : theme.highlight;
  const reward = contrastRatio(theme.highlight, theme.surface) >= 4.5 ? theme.highlight : theme.secondary;

  return ({
  "--field-paper": theme.background,
  "--field-sheet": theme.surface,
  "--field-well": `color-mix(in srgb, ${theme.surface} 93%, ${theme.text})`,
  "--field-hover": `color-mix(in srgb, ${theme.surface} 84%, ${theme.accent})`,
  "--field-ink": theme.text,
  "--field-quiet": theme.muted,
  "--field-muted": `color-mix(in srgb, ${theme.muted} 86%, ${theme.text})`,
  "--field-rule": theme.border,
  "--field-control": theme.muted,
  "--field-action": action,
  "--field-action-wash": `color-mix(in srgb, ${action} 18%, ${theme.surface})`,
  "--field-button": theme.accent,
  "--field-button-hover": `color-mix(in srgb, ${theme.accent} 86%, ${theme.text})`,
  "--field-button-text": readableButtonText(theme.accent),
  "--field-reward": reward,
  "--field-info": info,
  "--field-priority": reward,
  "--field-night-ink": theme.text,
  "--field-night-quiet": theme.muted,
  "--field-night-action": action,
  "--field-night-reward": reward,
  "--field-night-info": info,
  "--field-night-priority": reward,
  "--field-danger": theme.mode === "light" ? "#a93432" : "#ffaaa3",
  "--field-scrim": `color-mix(in srgb, ${theme.background} 82%, transparent)`,
  "--field-plate": theme.surface,
  "--field-plate-rule": theme.border,
  "--field-clear": "transparent",
  "--field-scene": prefs.showWallpaper
    ? [theme.scene, theme.sceneFallback].filter((asset): asset is string => Boolean(asset)).map((asset) => `url("${asset}")`).join(", ")
    : "none",
  });
};

function readableButtonText(hex: string): string {
  return contrastRatio(hex, "#000000") >= 4.5 ? "#000000" : "#ffffff";
}

const themeFor = (skin: string | undefined): ThemePreset =>
  THEME_CATALOG.find((theme) => theme.id === skin) ?? THEME_CATALOG.find((theme) => theme.id === DEFAULT_SKIN)!;

interface ThemeContextValue extends ThemePrefs {
  update: (patch: Partial<ThemePrefs>) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}

function applyToDocument(prefs: ThemePrefs) {
  const el = document.documentElement;
  const theme = themeFor(prefs.skin);
  el.dataset.skin = theme.id;
  el.dataset.mode = theme.mode;
  el.dataset.characterMotion = prefs.animateCharacters ? "on" : "off";
  for (const [name, value] of Object.entries(cssVariables(theme, prefs))) el.style.setProperty(name, value);
  if (Capacitor.isNativePlatform()) {
    void nativeTheme.setSystemBars({ background: theme.background, light: theme.mode === "light" }).catch(() => undefined);
  }
}

export function applyThemeSkin(skin: Skin) {
  applyToDocument({ ...THEME_DEFAULTS, skin });
}

function readPrefs(): ThemePrefs {
  const stored = JSON.parse(localStorage.getItem("karma-prefs") ?? "{}") as Partial<ThemePrefs>;
  return {
    skin: themeFor(stored.skin).id,
    view: stored.view === "focus" ? "focus" : "board",
    showSeconds: typeof stored.showSeconds === "boolean" ? stored.showSeconds : true,
    showWallpaper: typeof stored.showWallpaper === "boolean" ? stored.showWallpaper : true,
    mascotStyle: stored.mascotStyle === "normal" ? "normal" : "gym",
    animateCharacters: typeof stored.animateCharacters === "boolean" ? stored.animateCharacters : true,
  };
}

export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<ThemePrefs>(THEME_DEFAULTS);

  useEffect(() => {
    try {
      // Old wallpaper uploads could be large data URLs. Remove them during the migration.
      localStorage.removeItem("karma-bg");
      const restored = readPrefs();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the browser's persisted appearance.
      setPrefs(restored);
      applyToDocument(restored);
      localStorage.setItem("karma-prefs", JSON.stringify(restored));
    } catch {
      applyToDocument(THEME_DEFAULTS);
    }
  }, []);

  const update = useCallback((patch: Partial<ThemePrefs>) => {
    const applyPatch = () => setPrefs((current) => {
      const next: ThemePrefs = {
        ...current,
        ...patch,
        skin: themeFor(patch.skin ?? current.skin).id,
      };
      applyToDocument(next);
      try {
        localStorage.setItem("karma-prefs", JSON.stringify(next));
      } catch {
        // Keep the selected theme for this session when storage is unavailable.
      }
      return next;
    });
    const nextSkin = themeFor(patch.skin ?? prefs.skin).id;
    if (patch.skin && nextSkin !== prefs.skin) {
      const root = document.documentElement;
      window.clearTimeout(themeSwitchTimer);
      delete root.dataset.themeSwitch;
      void root.offsetWidth;
      root.dataset.themeSwitch = "true";
      applyPatch();
      themeSwitchTimer = window.setTimeout(() => { delete root.dataset.themeSwitch; }, 560);
      return;
    }
    applyPatch();
  }, [prefs.skin]);

  return <ThemeContext.Provider value={{ ...prefs, update }}>{children}</ThemeContext.Provider>;
}

const bootThemes = JSON.stringify(THEME_CATALOG);
const bootFallback = JSON.stringify(DEFAULT_SKIN);

/** Apply the selected palette before first paint in both the website and bundled mobile app. */
export const THEME_BOOT_SCRIPT = `try{var themes=${bootThemes};var fallback=${bootFallback};var p=JSON.parse(localStorage.getItem("karma-prefs")||"{}");var t=themes.find(function(x){return x.id===p.skin})||themes.find(function(x){return x.id===fallback});var d=document.documentElement;var luminance=function(h){var c=h.slice(1).match(/.{2}/g).map(function(v){return parseInt(v,16)/255});return c.map(function(v){return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)}).reduce(function(sum,v,i){return sum+v*[.2126,.7152,.0722][i]},0)};var actionCandidates=t.mode==="light"?[t.secondary,t.accent,t.highlight,t.text]:[t.accent,t.secondary,t.highlight,t.text];var action=actionCandidates.find(function(c){var l=luminance(c);return(Math.max(l,luminance(t.surface))+.05)/(Math.min(l,luminance(t.surface))+.05)>=4.5})||t.text;var secondaryLum=luminance(t.secondary);var surfaceLum=luminance(t.surface);var info=(Math.max(secondaryLum,surfaceLum)+.05)/(Math.min(secondaryLum,surfaceLum)+.05)>=4.5?t.secondary:t.highlight;var highlightLum=luminance(t.highlight);var reward=(Math.max(highlightLum,surfaceLum)+.05)/(Math.min(highlightLum,surfaceLum)+.05)>=4.5?t.highlight:t.secondary;var buttonInk=(Math.max(luminance(t.accent),0)+.05)/(Math.min(luminance(t.accent),0)+.05)>=4.5?"#000000":"#ffffff";var v={"--field-paper":t.background,"--field-sheet":t.surface,"--field-well":"color-mix(in srgb, "+t.surface+" 93%, "+t.text+")","--field-hover":"color-mix(in srgb, "+t.surface+" 84%, "+t.accent+")","--field-ink":t.text,"--field-quiet":t.muted,"--field-muted":"color-mix(in srgb, "+t.muted+" 86%, "+t.text+")","--field-rule":t.border,"--field-control":t.muted,"--field-action":action,"--field-action-wash":"color-mix(in srgb, "+action+" 18%, "+t.surface+")","--field-button":t.accent,"--field-button-hover":"color-mix(in srgb, "+t.accent+" 86%, "+t.text+")","--field-button-text":buttonInk,"--field-reward":reward,"--field-info":info,"--field-priority":reward,"--field-night-ink":t.text,"--field-night-quiet":t.muted,"--field-night-action":action,"--field-night-reward":reward,"--field-night-info":info,"--field-night-priority":reward,"--field-danger":t.mode==="light"?"#a93432":"#ffaaa3","--field-scrim":"color-mix(in srgb, "+t.background+" 82%, transparent)","--field-plate":t.surface,"--field-plate-rule":t.border,"--field-clear":"transparent","--field-scene":p.showWallpaper===false?"none":("url("+JSON.stringify(t.scene)+")"+(t.sceneFallback?", url("+JSON.stringify(t.sceneFallback)+")":""))};d.dataset.skin=t.id;d.dataset.mode=t.mode;d.dataset.characterMotion=p.animateCharacters===false?"off":"on";Object.keys(v).forEach(function(k){d.style.setProperty(k,v[k])})}catch(e){}`;
