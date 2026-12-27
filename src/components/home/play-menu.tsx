"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, DoorOpen, Plus, UserRound, Zap } from "lucide-react";
import { STORAGE_KEYS, validateNickname } from "@/constants/game";
import { usePersistentValue } from "@/hooks/use-persistent-value";
import { useAudio } from "@/components/settings/audio-provider";
export function PlayMenu() {
  const [nickname, setNickname] = usePersistentValue(STORAGE_KEYS.nickname, "");
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const reducedMotion = useReducedMotion();
  const { play } = useAudio();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    play();
    const invalid = validateNickname(nickname);
    setError(invalid);
    if (invalid) { input.current?.focus(); return; }
    setNickname(nickname.trim());
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    router.push(button?.value || "/create");
  }
  return <motion.form className="play-menu" onSubmit={submit} initial={false} animate={{ opacity: 1 }} transition={{ duration: reducedMotion ? 0 : .3 }} noValidate>
    <div className="nickname-label"><label htmlFor="nickname">Твојот прекар</label><span>Како да те викаме?</span></div>
    <div className={`nickname-input${error ? " has-error" : ""}`}><UserRound size={20} aria-hidden="true" /><input ref={input} id="nickname" name="nickname" autoComplete="nickname" placeholder="Внеси прекар..." value={nickname} maxLength={20} aria-invalid={!!error} aria-describedby={error ? "nickname-error" : "nickname-hint"} onChange={event => { setNickname(event.target.value); setError(null); }} /><span aria-hidden="true">{nickname.length}/20</span></div>
    <div className="input-help" aria-live="polite">{error ? <p id="nickname-error" className="error-text">{error}</p> : <p id="nickname-hint">2–20 знаци. Добриот прекар е половина победа.</p>}</div>
    <div className="game-actions">
      <motion.button whileTap={reducedMotion ? undefined : { scale: .985 }} type="submit" value="/create" className="action-button action-primary"><span className="action-icon"><Plus size={25} /></span><span><strong>Креирај игра</strong><small>Твоја соба, твоја екипа</small></span><ArrowRight size={21} /></motion.button>
      <motion.button whileTap={reducedMotion ? undefined : { scale: .985 }} type="submit" value="/join" className="action-button action-secondary"><span className="action-icon"><DoorOpen size={24} /></span><span><strong>Приклучи се на игра</strong><small>Влези со код од пријател</small></span><ArrowRight size={21} /></motion.button>
      <div className="mode-divider"><span />или прифати го предизвикот сам<span /></div>
      <motion.button whileTap={reducedMotion ? undefined : { scale: .985 }} type="submit" value="/solo" className="action-button action-solo"><span className="action-icon"><Zap size={24} /></span><span><strong>Играј сам</strong><small>Ти, буквата и времето</small></span><ArrowRight size={21} /></motion.button>
    </div>
  </motion.form>;
}
