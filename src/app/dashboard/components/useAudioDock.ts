"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import library from "@/lib/audio-library.json";
import { FocusAudioEngine } from "@/lib/focus-audio.mjs";
import type { AudioCommandEventDetail } from "@/lib/assistant/audioCommands";

export type AmbKey = keyof typeof library.ambience;
export const AMB_KEYS: AmbKey[] = ["rain", "fire", "wind", "ocean"];
export const AMBIENCE = library.ambience;

interface SoundState {
  on: boolean;
  vol: number;
  loading: boolean;
  error: string | null;
}

export function useAudioDock({ ambienceOnly = false }: { ambienceOnly?: boolean } = {}) {
  const [state, setState] = useState({
    tracks: library.tracks,
    track: 0,
    playing: false,
    loading: false,
    error: null as string | null,
    customName: null as string | null,
    currentTime: 0,
    duration: 0,
    shuffle: false,
    repeatMode: "all" as "off" | "one" | "all",
    musicVol: 65,
    ambVol: 70,
    snd: {
      rain: { on: false, vol: 60, loading: false, error: null },
      fire: { on: false, vol: 55, loading: false, error: null },
      wind: { on: false, vol: 45, loading: false, error: null },
      ocean: { on: false, vol: 55, loading: false, error: null },
    } as Record<AmbKey, SoundState>,
  });
  const engine = useRef<FocusAudioEngine | null>(null);

  const getEngine = useCallback(() => {
    if (!engine.current) {
      engine.current = new FocusAudioEngine({
        tracks: library.tracks,
        ambience: library.ambience,
        onMusic: (update) => setState((current) => ({ ...current, ...update })),
        onAmbience: (key, update) => setState((current) => ({
          ...current,
          snd: { ...current.snd, [key]: { ...current.snd[key as AmbKey], ...update } },
        })),
      });
    }
    return engine.current;
  }, []);

  useEffect(() => () => {
    engine.current?.dispose();
    engine.current = null;
  }, []);

  const toggleMusic = useCallback(async () => {
    try { await getEngine().toggleMusic(); }
    catch { setState((current) => ({ ...current, playing: false, loading: false, error: "Audio is unavailable in this browser. Please try another browser." })); }
  }, [getEngine]);

  const playMusic = useCallback(async () => {
    try { return await getEngine().playMusic(); }
    catch { setState((current) => ({ ...current, playing: false, loading: false, error: "Audio is unavailable in this browser. Please try another browser." })); return false; }
  }, [getEngine]);

  const pauseMusic = useCallback(async () => {
    if (state.playing) await toggleMusic();
    return true;
  }, [state.playing, toggleMusic]);

  const pickTrack = useCallback((index: number) => {
    try { getEngine().selectTrack(index); }
    catch { setState((current) => ({ ...current, error: "The song could not be selected. Please try again." })); }
  }, [getEngine]);

  const setMusicVol = useCallback((vol: number) => {
    setState((current) => ({ ...current, musicVol: vol }));
    getEngine().setMusicVolume(vol);
  }, [getEngine]);

  const setSndVol = useCallback((key: AmbKey, vol: number) => {
    setState((current) => ({ ...current, snd: { ...current.snd, [key]: { ...current.snd[key], vol } } }));
    getEngine().setAmbientVolume(key, vol);
  }, [getEngine]);

  const setAmbVol = useCallback((vol: number) => {
    setState((current) => ({ ...current, ambVol: vol }));
    getEngine().setAmbientMaster(vol);
  }, [getEngine]);

  const toggleSnd = useCallback(async (key: AmbKey) => {
    try { await getEngine().toggleAmbience(key); return true; }
    catch { setState((current) => ({ ...current, snd: { ...current.snd, [key]: { ...current.snd[key], on: false, loading: false, error: "Audio could not start. Tap to retry." } } })); return false; }
  }, [getEngine]);

  useEffect(() => {
    const onAudioCommand = (event: Event) => {
      const detail = (event as CustomEvent<AudioCommandEventDetail>).detail;
      const command = detail.command;
      if (command.kind === "music" && ambienceOnly) return;
      detail.handled = true;
      detail.snapshot = async () => command.kind === "ambience"
        ? getEngine().ambienceSnapshot()
        : getEngine().musicSnapshot();
      detail.execute = async () => {
        if (command.kind === "ambience" && "action" in command && command.action === "status") {
          const current = getEngine().ambienceSnapshot();
          const playing = AMB_KEYS.filter(key => (current as Record<string, unknown>)[key] === true);
          return `Ambience: ${playing.join(", ") || "none playing"}.`;
        }
        if (command.kind === "ambience" && "action" in command && command.action === "volume") {
          if (command.key === "master") {
            setAmbVol(command.value);
            return `Ambience master volume set to ${command.value} percent.`;
          }
          setSndVol(command.key, command.value);
          return `${AMBIENCE[command.key].name} volume set to ${command.value} percent.`;
        }
        if (command.kind === "ambience" && "enabled" in command) {
          const current = state.snd[command.key].on;
          if (current === command.enabled) return `${AMBIENCE[command.key].name} is already ${current ? "on" : "off"}.`;
          const started = await toggleSnd(command.key);
          return started ? `${command.enabled ? "Started" : "Stopped"} ${AMBIENCE[command.key].name.toLowerCase()}.` : `Couldn’t start ${AMBIENCE[command.key].name.toLowerCase()}.`;
        }
        if (command.action === "shuffle") {
          const enabled = getEngine().setShuffle(command.enabled);
          setState(current => ({ ...current, shuffle: enabled }));
          return `Shuffle ${enabled ? "on" : "off"}.`;
        }
        if (command.action === "repeat") {
          const mode = command.mode;
          getEngine().setRepeatMode(mode);
          setState(current => ({ ...current, repeatMode: mode }));
          return mode === "off" ? "Track repeat is off." : mode === "one" ? "Repeating this track." : "Repeating the playlist.";
        }
        if (command.action === "status") {
          const track = state.tracks[state.track]?.name ?? "the current track";
          const position = state.duration > 0 ? ` ${Math.floor(state.currentTime / 60)}:${String(Math.floor(state.currentTime % 60)).padStart(2, "0")} of ${Math.floor(state.duration / 60)}:${String(Math.floor(state.duration % 60)).padStart(2, "0")}.` : "";
          return `${track} is ${state.playing ? "playing" : "paused"}.${position}`;
        }
        if (command.action === "volume") {
          if (typeof command.value !== "number") return "I couldn’t read that volume.";
          setMusicVol(command.value);
          return `Music volume set to ${command.value} percent.`;
        }
        if (command.action === "volumeAdjust") {
          const volume = Math.max(0, Math.min(100, state.musicVol + command.value));
          setMusicVol(volume);
          return `Music volume set to ${volume} percent.`;
        }
        if (command.action === "seek") {
          if (typeof command.value !== "number" || state.duration <= 0) return "Track position isn’t available yet.";
          const seconds = Math.min(command.value, state.duration);
          getEngine().seek(seconds);
          return `Moved to ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}.`;
        }
        if (command.action === "seekAdjust") {
          if (state.duration <= 0) return "Track position isn’t available yet.";
          const seconds = Math.max(0, Math.min(state.currentTime + command.value, state.duration));
          getEngine().seek(seconds);
          return `Moved to ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}.`;
        }
        if (command.action === "play") {
          if (state.playing) return "Music is already playing.";
          return await playMusic() ? "Music is playing." : "Music couldn’t start. Check the audio player.";
        }
        if (command.action === "pause") {
          if (!state.playing) return "Music is already paused.";
          await pauseMusic();
          return "Paused the music.";
        }
        const index = command.action === "select" ? command.trackIndex :
          command.action === "next" ? getEngine().nextTrackIndex() : (state.track + state.tracks.length - 1) % state.tracks.length;
        if (typeof index !== "number") return "I couldn’t find that song.";
        pickTrack(index);
        return `Selected ${state.tracks[index]?.name ?? "the next track"}.`;
      };
    };
    window.addEventListener("karma:audio-command", onAudioCommand);
    return () => window.removeEventListener("karma:audio-command", onAudioCommand);
  }, [ambienceOnly, getEngine, pickTrack, playMusic, pauseMusic, setMusicVol, setSndVol, setAmbVol, state, toggleSnd]);

  const uploadMusic = async (file: File) => {
    try { await getEngine().useCustomFile(file); }
    catch { setState((current) => ({ ...current, error: "Please choose a playable MP3 file." })); }
  };

  return {
    state, toggleMusic, pickTrack, setMusicVol, toggleSnd, setSndVol, setAmbVol, uploadMusic,
    prevTrack: () => pickTrack((state.track + library.tracks.length - 1) % library.tracks.length),
    nextTrack: () => pickTrack((state.track + 1) % library.tracks.length),
    seek: (time: number) => engine.current?.seek(time),
    useDefaultPlaylist: () => pickTrack(state.track),
  };
}
