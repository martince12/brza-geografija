"use client";
import { useEffect, useRef } from "react";
import { useAudio } from "@/components/settings/audio-provider";
import type { GameSnapshot, Round } from "./model";
import type { SoundEffect } from "@/lib/audio";
const played = new Set<string>();
export function useGameAudio(data: GameSnapshot | null, round: Round | undefined, seconds: number) {
  const audio = useAudio();
  const latestAudio = useRef(audio);
  useEffect(() => { latestAudio.current = audio; }, [audio]);
  const phase = data?.room.game_phase;
  useEffect(() => {
    if (!round || !phase || !audio.settings.effects) return;
    let key = `${round.id}:${phase}`;
    let effect: SoundEffect = "click", text = "";
    if (phase === "roulette") { effect = round.round_number === 1 ? "gameStart" : "roulette"; text = round.round_number === 1 ? "Подготви се! Започнува првата рунда!" : "Подготви се!"; }
    else if (phase === "active" && seconds > 0 && seconds <= 5) { key += `:${seconds}`; effect = "countdown"; }
    else if (phase === "active" && seconds > 5) { effect = "reveal"; }
    else if (phase === "intermission" || phase === "review") { effect = round.completion_reason === "stop" ? "stop" : "roundComplete"; text = round.completion_reason === "timeout" ? "Времето истече!" : "Рундата заврши!"; }
    else if (phase === "completed") { effect = "gameComplete"; text = "Играта заврши!"; }
    else return;
    function once(id: string, sound: SoundEffect, announcement: string) {
      if (played.has(id)) return;
      try { if (sessionStorage.getItem(`brza:cue:${id}`)) { played.add(id); return; } sessionStorage.setItem(`brza:cue:${id}`, "1"); } catch { /* Memory still prevents duplicate rerenders. */ }
      played.add(id); latestAudio.current.play(sound);
      if (announcement) latestAudio.current.announce(announcement);
    }
    once(key, effect, text);
    if (phase === "intermission" && seconds <= 5 && seconds > 0 && data && round.round_number < data.room.rounds_count) once(`${round.id}:next`, "intermission", "Следната рунда започнува наскоро.");
  }, [phase, round, seconds, audio.settings.effects, data]);
}
