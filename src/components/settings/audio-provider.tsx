"use client";
import { createContext, useContext, useRef } from "react";
import { AudioManager, type SoundEffect } from "@/lib/audio";
import { STORAGE_KEYS } from "@/constants/game";
import { usePersistentValue } from "@/hooks/use-persistent-value";
type AudioSettings = { music: boolean; effects: boolean };
const defaults: AudioSettings = { music: true, effects: true };
const AudioContext = createContext<{ settings: AudioSettings; toggle: (key: keyof AudioSettings) => void; play: (effect?: SoundEffect) => void } | null>(null);
export function AudioProvider({ children }: { children: React.ReactNode }) {
  const [stored, save] = usePersistentValue(STORAGE_KEYS.audio, JSON.stringify(defaults));
  const manager = useRef<AudioManager | null>(null);
  let settings = defaults;
  try {
    const parsed = JSON.parse(stored);
    if (parsed && typeof parsed.music === "boolean" && typeof parsed.effects === "boolean") settings = { music: parsed.music, effects: parsed.effects };
  } catch { /* Ignore malformed saved preferences. */ }
  function play(effect: SoundEffect = "click", preferences = settings) {
    manager.current ??= new AudioManager();
    manager.current.configure(preferences);
    void manager.current.play(effect);
  }
  function toggle(key: keyof AudioSettings) {
    const next = { ...settings, [key]: !settings[key] };
    save(JSON.stringify(next));
    play("click", next);
  }
  return <AudioContext.Provider value={{ settings, toggle, play }}>{children}</AudioContext.Provider>;
}
export function useAudio() {
  const context = useContext(AudioContext);
  if (!context) throw new Error("useAudio requires AudioProvider");
  return context;
}
