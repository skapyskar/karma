import library from "../audio-library.json" with { type: "json" };
import { normalizeUtterance } from "./localCommands";

export type AmbienceKey = keyof typeof library.ambience;
export type AmbienceVolumeKey = AmbienceKey | "master";
export type AudioCommand =
  | { kind: "music"; action: "play" | "pause" | "next" | "previous" | "select" | "status" | "volume" | "seek"; trackIndex?: number; trackName?: string; value?: number }
  | { kind: "music"; action: "search"; query: string }
  | { kind: "music"; action: "shuffle"; enabled: boolean }
  | { kind: "music"; action: "repeat"; mode: "off" | "one" | "all" }
  | { kind: "music"; action: "volumeAdjust" | "seekAdjust"; value: number }
  | { kind: "ambience"; key: AmbienceKey; enabled: boolean }
  | { kind: "ambience"; action: "volume"; key: AmbienceVolumeKey; value: number }
  | { kind: "ambience"; action: "status" };

const ambienceAliases: Record<AmbienceKey, string[]> = {
  rain: ["rain", "rain sounds", "rain ambience"],
  fire: ["fire", "fireplace", "fire sounds", "fireplace sounds"],
  wind: ["wind", "snow wind", "wind sounds", "snow wind sounds"],
  ocean: ["ocean", "ocean sounds", "ocean ambience", "waves", "wave sounds", "sea"],
};

function keyForAmbience(value: string): AmbienceKey | null {
  const normalized = value.replace(/^(?:the|some)\s+/, "").replace(/\s+(?:sounds?|ambience|audio)$/, "").trim();
  const matches = (Object.entries(ambienceAliases) as Array<[AmbienceKey, string[]]>)
    .filter(([, aliases]) => aliases.some(alias => alias === value || alias.replace(/\s+(?:sounds?|ambience)$/, "") === normalized));
  return matches.length === 1 ? matches[0][0] : null;
}

const hindiAmbienceAliases: Record<AmbienceKey, string[]> = {
  rain: ["बारिश", "वर्षा"], fire: ["आग", "अग्नि"], wind: ["हवा", "पवन"], ocean: ["समुद्र", "सागर", "लहरें"],
};

/** Parse one grounded ambience level request for local controls and provider intent checks. */
export function parseAmbienceVolumeCommand(input: string): Extract<AudioCommand, { kind: "ambience"; action: "volume" }> | null {
  const phrase = normalizeUtterance(input).normalize("NFKC").toLocaleLowerCase()
    .replace(/[०-९]/g, digit => String("०१२३४५६७८९".indexOf(digit))).trim();
  if (!phrase || /\b(?:don't|do not|never|without|except|unless)\b|\b(?:and then|then|and also|but|aur)\b|और/u.test(phrase)) return null;
  const amount = /(\d{1,3})\s*(?:%|percent(?:age)?|प्रतिशत)?(?:\s*(?:कर\s*दो|करो|सेट\s*करो|karo|kar\s*do))?$/u.exec(phrase);
  if (!amount) return null;
  const value = Number(amount[1]);
  if (value > 100) return null;
  const prefix = phrase.slice(0, amount.index).trim();
  const volumeWords = /\b(?:volume|vol|ambience|ambient|sound|sounds|master|overall|all)\b|आवाज़|आवाज|ध्वनि|वॉल्यूम|अम्बिएंस|आम्बिएंस/u;
  const assignment = /\b(?:set|make|change|adjust|to|kar\s*do|karo)\b|कर\s*दो|करो|सेट|बदल/u;
  if (!volumeWords.test(prefix) || !assignment.test(phrase)) return null;
  const matches = (Object.entries(hindiAmbienceAliases) as Array<[AmbienceKey, string[]]>)
    .filter(([, aliases]) => aliases.some(alias => prefix.includes(alias)))
    .map(([key]) => key);
  for (const [key, aliases] of Object.entries(ambienceAliases) as Array<[AmbienceKey, string[]]>) {
    if (aliases.some(alias => new RegExp(`(?:^|\\s)${alias}(?:$|\\s)`, "i").test(prefix))) matches.push(key);
  }
  const distinct = [...new Set(matches)];
  if (distinct.length > 1) return null;
  const explicitMaster = /\b(?:master|overall|all)\b|सभी|पूरा|मुख्य/u.test(prefix);
  const ambienceScope = /\b(?:ambience|ambient)\b|अम्बिएंस|आम्बिएंस/u.test(prefix);
  // A generic "set volume" request belongs to music. Claim it only when the
  // request explicitly names ambience or one of its channels.
  if (distinct.length && explicitMaster) return null;
  if (!distinct.length && !explicitMaster && !ambienceScope) return null;
  const key: AmbienceVolumeKey | null = distinct[0] ?? "master";
  return key ? { kind: "ambience", action: "volume", key, value } : null;
}

function normalizeTrackText(value: string) { return value.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }

export function resolveMusicTrack(value: string) {
  const normalized = normalizeTrackText(value);
  const matches = library.tracks.flatMap((track, index) => normalizeTrackText(track.name) === normalized
    ? [{ index, name: track.name, artist: track.artist, src: track.src }] : []);
  return matches.length === 1 ? matches[0] : null;
}

export function searchMusicTracks(query: string, limit = 8) {
  const terms = normalizeTrackText(query).split(/\s+/).filter(Boolean);
  if (!terms.length || terms.length > 12) return [];
  const ranked = library.tracks.map((track, index) => {
    const name = normalizeTrackText(track.name);
    const artist = normalizeTrackText(track.artist);
    const score = terms.reduce((value, term) => value + (name.includes(term) ? 2 : artist.includes(term) ? 1 : 0), 0);
    return { index, name: track.name, artist: track.artist, score };
  }).filter(track => track.score > 0).sort((a,b) => b.score-a.score || a.index-b.index).slice(0, Math.max(1, Math.min(8, limit)));
  return ranked.map(({ index, name, artist }) => ({ index, name, artist }));
}

function trackIndexFor(value: string): number | null {
  return resolveMusicTrack(value)?.index ?? null;
}

/** Parse only complete, unambiguous single-channel audio controls. */
export function parseAudioCommand(input: string): AudioCommand | null {
  const phrase = normalizeUtterance(input).toLowerCase();
  if (!phrase || /\b(?:don't|do not|never|without|except|unless)\b/.test(phrase) ||
    /\b(?:and then|then|and also|but)\b/.test(phrase)) return null;

  const ambienceVolume = parseAmbienceVolumeCommand(input);
  if (ambienceVolume) return ambienceVolume;

  if (/^(?:play|start|resume)(?: the)? music$/.test(phrase)) return { kind: "music", action: "play" };
  if (/^(?:pause|stop)(?: the)? music$/.test(phrase)) return { kind: "music", action: "pause" };
  if (/^(?:what(?:'s| is) (?:the )?)?(?:music )?(?:playback )?status$/.test(phrase) || /^(?:is|what is) (?:the )?music playing\??$/.test(phrase)) return { kind: "music", action: "status" };
  if (/^(?:what is|what's|show)(?: the)? ambience status$/.test(phrase)) return { kind: "ambience", action: "status" };
  const search = phrase.match(/^(?:search|find|look for) (?:the )?(?:music|playlist|tracks?|songs?) (?:for )?(.+)$/);
  if (search) return { kind: "music", action: "search", query: search[1].trim() };
  const volume = phrase.match(/^(?:set )?(?:the )?(?:music )?volume (?:to )?(\d{1,3})(?: percent)?$/);
  if (volume) {
    const value = Number(volume[1]);
    if (value <= 100) return { kind: "music", action: "volume", value };
  }
  const relativeVolume = phrase.match(/^(?:(?:turn|make) (?:the )?(?:music )?volume|volume) (up|down)(?: by (\d{1,2})(?: percent)?)?$/) ??
    phrase.match(/^(increase|decrease) (?:the )?(?:music )?volume(?: by (\d{1,2})(?: percent)?)?$/);
  if (relativeVolume) {
    const direction = relativeVolume[1] === "up" || relativeVolume[1] === "increase" ? 1 : -1;
    return { kind: "music", action: "volumeAdjust", value: direction * Number(relativeVolume[2] ?? 10) };
  }
  const seek = phrase.match(/^(?:seek|go) (?:to )?(\d{1,3})(?: seconds?)?$/);
  if (seek) return { kind: "music", action: "seek", value: Number(seek[1]) };
  const relativeSeek = phrase.match(/^(?:skip )?(forward|ahead|rewind|back) (\d{1,3}) seconds?$/);
  if (relativeSeek) return { kind: "music", action: "seekAdjust", value: (relativeSeek[1] === "forward" || relativeSeek[1] === "ahead" ? 1 : -1) * Number(relativeSeek[2]) };
  if (/^(?:next|skip)(?: (?:the )?(?:track|song))?$/.test(phrase)) return { kind: "music", action: "next" };
  if (/^(?:previous|prev|go back)(?: (?:the )?(?:track|song))?$/.test(phrase)) return { kind: "music", action: "previous" };
  const shuffle = phrase.match(/^(?:turn )?shuffle(?: music)?(?: (on|off))?$/);
  if (shuffle) return { kind: "music", action: "shuffle", enabled: shuffle[1] !== "off" };
  const repeat = phrase.match(/^(?:repeat|loop)(?: (?:the )?(?:music|track|song))?(?: (off|one|all))?$/);
  if (repeat) {
    const explicitMode = repeat[1];
    const mode: "off" | "one" | "all" = explicitMode === "off" || explicitMode === "one" || explicitMode === "all"
      ? explicitMode
      : /\b(?:track|song)\b/.test(phrase) ? "one" : "all";
    return { kind: "music", action: "repeat", mode };
  }

  const namedTrack = phrase.match(/^play (?:the )?(?:track|song )?(.+)$/);
  if (namedTrack && !/^(?:music|ambience|audio|sounds?)$/.test(namedTrack[1])) {
    const trackIndex = trackIndexFor(namedTrack[1]);
    if (trackIndex !== null) return { kind: "music", action: "select", trackIndex, trackName: library.tracks[trackIndex].name };
  }

  const ambience = phrase.match(/^(?:turn|switch) (on|off) (?:the )?(.+)$/) ??
    phrase.match(/^(play|start|stop|pause) (?:the )?(.+)$/);
  if (ambience) {
    const enabled = ambience[1] === "on" || ambience[1] === "play" || ambience[1] === "start";
    const key = keyForAmbience(ambience[2]);
    if (key) return { kind: "ambience", key, enabled };
  }
  return null;
}

export interface AudioCommandEventDetail {
  command: AudioCommand;
  handled: boolean;
  execute?: () => Promise<string>;
  snapshot?: () => Promise<Record<string, unknown>>;
}

export interface VerifiedAudioCommandResult { success: boolean; message: string; state?: Record<string, unknown> }

/** Sends a typed command to the active platform audio adapter and awaits its result. */
export async function dispatchAudioCommand(command: AudioCommand): Promise<string> {
  return (await dispatchAudioCommandVerified(command)).message;
}

/** Execute through the mounted platform player and capture its state after the action. */
export async function dispatchAudioCommandVerified(command: AudioCommand, current:()=>boolean = ()=>true): Promise<VerifiedAudioCommandResult> {
  if (!current()) return { success:false, message:"The audio request is no longer authorized." };
  if (command.kind === "music" && command.action === "search") {
    const matches = searchMusicTracks(command.query);
    return { success: true, message: matches.length ? `Found ${matches.length} matching tracks.` : "No matching tracks were found.",
      state: { matches, query: command.query } };
  }
  if (typeof window === "undefined") return { success: false, message: "Audio controls are unavailable here." };
  const detail: AudioCommandEventDetail = { command, handled: false };
  window.dispatchEvent(new CustomEvent<AudioCommandEventDetail>("karma:audio-command", { detail }));
  if (!detail.handled || !detail.execute) return { success: false, message: "I couldn’t reach the audio controls. Open Focus → Audio and try again." };
  try {
    const before = detail.snapshot ? await detail.snapshot() : undefined;
    if (!current()) return { success:false, message:"The audio request is no longer authorized." };
    const message = await detail.execute();
    const state = detail.snapshot ? await detail.snapshot() : undefined;
    if (!current()) return { success:false, message:"The audio request is no longer authorized." };
    const ambientVolumes = state?.ambientVolumes && typeof state.ambientVolumes === "object"
      ? state.ambientVolumes as Record<string, unknown> : undefined;
    const ambienceVolume = command.kind === "ambience" && "action" in command && command.action === "volume" &&
      (command.key === "master" ? state?.masterVolume === command.value : ambientVolumes?.[command.key] === command.value);
    const success = command.kind === "music" && command.action === "status" || command.kind === "ambience" && "action" in command && command.action === "status"
      ? !!state
      : ambienceVolume
      ? true
      : command.kind === "ambience" ? "enabled" in command && !!state && state[command.key] === command.enabled
      : command.action === "pause" ? state?.playing === false
      : command.action === "play" ? state?.playing === true
      : command.action === "volume" ? typeof state?.volume === "number" && state.volume === command.value
      : command.action === "volumeAdjust" ? typeof before?.volume === "number" && typeof state?.volume === "number" &&
        state.volume === Math.max(0, Math.min(100, Number(before.volume) + command.value))
      : command.action === "next" || command.action === "previous" ? state?.playing === true && typeof state.asset === "string" && state.asset.length > 0
      : command.action === "select" ? state?.playing === true && typeof state.asset === "string" &&
        (!!command.trackName ? state.asset.endsWith(resolveMusicTrack(command.trackName)?.src ?? "\0") : state.asset.length > 0)
      : command.action === "shuffle" ? state?.shuffle === command.enabled
      : command.action === "repeat" ? state?.repeatMode === command.mode
      : command.action === "seek" ? typeof state?.currentTime === "number" && Math.abs(state.currentTime - Number(command.value)) <= 1
      : command.action === "seekAdjust" ? typeof before?.currentTime === "number" && typeof state?.currentTime === "number" &&
        Math.abs(state.currentTime - Math.max(0, Number(before.currentTime) + command.value)) <= 1
      : false;
    const truthfulMessage = success || /couldn.t|did not|unavailable|is already|isn.t available/i.test(message)
      ? message : "The audio player did not confirm the requested playback state.";
    return { success, message: truthfulMessage, ...(state ? { state } : {}) };
  } catch { return { success: false, message: "The audio player couldn’t complete that command. Check the Focus audio controls and try again." }; }
}
