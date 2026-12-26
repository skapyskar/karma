import { useEffect, useState } from "react";
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Headphones, Pause, Play } from "lucide-react";
import library from "../src/lib/audio-library.json";
import type { AudioCommandEventDetail } from "../src/lib/assistant/audioCommands";

interface PlaybackState { playing: boolean; asset: string; ended: boolean; failed?: boolean; currentTime?: number; duration?: number; volume?: number; shuffle?: boolean; repeatMode?: "off" | "one" | "all" }
const player = registerPlugin<{ control(options: {
  action: "play" | "pause" | "state" | "volume" | "seek" | "shuffle" | "repeat"; asset?: string; title?: string; playlist?: typeof library.tracks; value?: number; enabled?: boolean; mode?: "off" | "one" | "all";
}): Promise<PlaybackState>;
  addListener(event: "playbackChanged", listener: (state: PlaybackState) => void): Promise<PluginListenerHandle>;
}>("KarmaPlayback");
// Android's MediaSession owns music only. Ambience plays in its own Web Audio
// engine so the two streams never replace one another.
const sources = library.tracks;

export function Playback({ expanded }: { expanded: boolean }) {
  const [selection, setSelection] = useState(sources[0].src);
  const [state, setState] = useState<PlaybackState>({ playing: false, asset: "", ended: false });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const source = sources.find(item => item.src === selection) ?? sources[0];
  const current = sources.find(item => item.src === state.asset);
  const playing = state.playing && !state.ended && !state.failed;

  useEffect(() => {
    let disposed = false;
    const receive = (next: PlaybackState) => { if (!disposed) setState(next); };
    const refresh = () => {
      if (document.visibilityState === "visible") void player.control({ action: "state" }).then(receive).catch(() => {});
    };
    const subscription = player.addListener("playbackChanged", receive);
    void subscription.then(() => { if (!disposed) refresh(); }).catch(refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      void subscription.then(handle => handle.remove()).catch(() => {});
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    const onAudioCommand = (event: Event) => {
      const detail = (event as CustomEvent<AudioCommandEventDetail>).detail;
      const command = detail.command;
      if (command.kind !== "music") return;
      detail.handled = true;
      detail.snapshot = async () => await player.control({ action: "state" }) as unknown as Record<string, unknown>;
      detail.execute = async () => {
        if (command.action === "shuffle") {
          const next = await player.control({ action: "shuffle", enabled: command.enabled });
          setState(next);
          return `Shuffle ${next.shuffle ? "on" : "off"}.`;
        }
        if (command.action === "repeat") {
          const next = await player.control({ action: "repeat", mode: command.mode });
          setState(next);
          return command.mode === "off" ? "Track repeat is off." : command.mode === "one" ? "Repeating this track." : "Repeating the playlist.";
        }
        if (command.action === "pause") {
          const next = await player.control({ action: "pause" });
          setState(next);
          return next.playing ? "The music player did not pause." : "Paused the music.";
        }
        if (command.action === "status") {
          const name = current?.name ?? source.name;
          const position = typeof state.duration === "number" && state.duration > 0
            ? ` ${Math.floor((state.currentTime ?? 0) / 60)}:${String(Math.floor((state.currentTime ?? 0) % 60)).padStart(2, "0")} of ${Math.floor(state.duration / 60)}:${String(Math.floor((state.duration % 60) / 1)).padStart(2, "0")}.` : "";
          return `${name} is ${playing ? "playing" : "paused"}.${position}`;
        }
        if (command.action === "volume") {
          if (typeof command.value !== "number") return "I couldn’t read that volume.";
          const next = await player.control({ action: "volume", value: command.value });
          setState(next);
          return `Music volume set to ${command.value} percent.`;
        }
        if (command.action === "volumeAdjust") {
          const volume = Math.max(0, Math.min(100, (state.volume ?? 65) + command.value));
          const next = await player.control({ action: "volume", value: volume });
          setState(next);
          return `Music volume set to ${volume} percent.`;
        }
        if (command.action === "seek") {
          if (typeof command.value !== "number" || !state.duration) return "Track position isn’t available yet.";
          const seconds = Math.min(command.value, state.duration);
          const next = await player.control({ action: "seek", value: seconds });
          setState(next);
          return `Moved to ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}.`;
        }
        if (command.action === "seekAdjust") {
          if (!state.duration) return "Track position isn’t available yet.";
          const seconds = Math.max(0, Math.min((state.currentTime ?? 0) + command.value, state.duration));
          const next = await player.control({ action: "seek", value: seconds });
          setState(next);
          return `Moved to ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}.`;
        }
        const currentIndex = sources.findIndex(item => item.src === state.asset);
        const index = command.action === "select" ? command.trackIndex : command.action === "next"
          ? state.shuffle && sources.length > 1
            ? (Math.max(0, currentIndex) + 1 + Math.floor(Math.random() * (sources.length - 1))) % sources.length
            : ((currentIndex >= 0 ? currentIndex : sources.findIndex(item => item.src === selection)) + 1) % sources.length
          : command.action === "previous"
            ? ((currentIndex >= 0 ? currentIndex : sources.findIndex(item => item.src === selection)) + sources.length - 1) % sources.length
            : currentIndex >= 0 ? currentIndex : sources.findIndex(item => item.src === selection);
        if (typeof index !== "number" || index < 0 || !sources[index]) return "I couldn’t find that song.";
        const track = sources[index];
        setSelection(track.src);
        const next = await player.control({ action: "play", asset: track.src, title: track.name, playlist: library.tracks });
        setState(next);
        return next.playing && !next.failed ? `Playing ${track.name}.` : `Couldn’t play ${track.name}.`;
      };
    };
    window.addEventListener("karma:audio-command", onAudioCommand);
    return () => window.removeEventListener("karma:audio-command", onAudioCommand);
  }, [current?.name, playing, selection, source.name, state.asset, state.currentTime, state.duration, state.shuffle, state.volume]);

  async function control(action: "play" | "pause") {
    setBusy(true);
    setError("");
    try { setState(await player.control({ action, asset: source.src, title: source.name, ...(action === "play" && { playlist: library.tracks }) })); }
    catch { setError("Could not start the Android audio player."); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    const pause = () => { void player.control({ action: "pause" }).then(setState).catch(() => {}); };
    window.addEventListener("karma:pause-music", pause);
    return () => window.removeEventListener("karma:pause-music", pause);
  }, []);

  if (!expanded && !playing) return null;
  return <section aria-label="Focus audio" className="mobile-brief min-w-0 w-full max-w-full p-3 grid grid-cols-[minmax(0,1fr)] gap-3">
    {expanded && <label className="grid min-w-0 gap-1 text-sm">Music
      <select className="mobile-control min-h-11 min-w-0 max-w-full px-3 w-full" value={selection} onChange={event => setSelection(event.target.value)}>
        {sources.map(item => <option key={item.src} value={item.src}>{item.name}</option>)}
      </select>
    </label>}
    <div className="flex items-center gap-2">
      <Headphones size={18} className="text-acc shrink-0" aria-hidden="true" />
      <p className="flex-1 min-w-0 truncate text-sm">{playing ? current?.name : source.name}</p>
      <button className="mobile-primary grid place-items-center size-11 shrink-0" disabled={busy}
        aria-label={playing && (!expanded || source.src === state.asset) ? "Pause music" : "Play music"}
        onClick={() => void control(playing && (!expanded || source.src === state.asset) ? "pause" : "play")}>
        {playing && (!expanded || source.src === state.asset) ? <Pause size={18} /> : <Play size={18} />}
      </button>
    </div>
    {(error || state.failed) && <p role="alert" className="text-sm text-rosy">{error || "This audio couldn’t play. Try another track."}</p>}
  </section>;
}
