"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Clock3, Flag, RotateCw, Zap } from "lucide-react";
import { useReducedMotion } from "framer-motion";
import { MACEDONIAN_ALPHABET } from "@/constants/game";
import { GameShell } from "@/features/lobby/game-shell";
import { useGame } from "./use-game";
import { useGameAudio } from "./use-game-audio";
import { AnswerForm } from "./answer-form";
import { remainingSeconds, type GameSnapshot, type Round } from "./model";
function OwnAnswers({ data, round }: { data: GameSnapshot; round: Round }) {
  const answers = data.answers.find(answer => answer.round_id === round.id)?.answers ?? {};
  return <dl className="own-answers">{data.categories.map(category => <div key={category.id}><dt>{category.name}</dt><dd>{answers[category.id]?.trim() || "Без зачуван одговор"}</dd></div>)}</dl>;
}
function Roulette({ seconds }: { seconds: number }) {
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  useEffect(() => { if (reduced) return; const timer = setInterval(() => setIndex(value => (value+7)%31),75); return () => clearInterval(timer); }, [reduced]);
  return <section className="roulette-stage" aria-labelledby="roulette-title"><p className="section-kicker">Подготви се!</p><h1 id="roulette-title">Која буква е следна?</h1><div className="roulette-orbit" aria-hidden="true"><span className="roulette-letter">{reduced ? "?" : MACEDONIAN_ALPHABET[index]}</span><span className="roulette-spark">✦</span></div><p className="roulette-count" role="status">{seconds > 0 ? `Започнуваме за ${seconds}...` : "Ја чекаме буквата..."}</p><p className="field-hint">Буквата и полињата се откриваат кога ќе започне рундата.</p></section>;
}
export function Game({ code }: { code: string }) {
  const { data, clock, connected, error, refresh, retry } = useGame(code);
  const router = useRouter();
  const [now, setNow] = useState(0);
  useEffect(() => { const timer = setInterval(() => setNow(performance.now()),100); return () => clearInterval(timer); }, []);
  const round = data?.rounds.find(round => round.round_number === data.room.current_round);
  const phase = data?.room.game_phase;
  const deadline = phase === "roulette" ? round?.starts_at : phase === "active" ? round?.ends_at : phase === "intermission" ? round?.intermission_ends_at : null;
  const seconds = remainingSeconds(deadline ?? null, clock, Math.max(now,clock.receivedAt));
  useEffect(() => { if (phase === "waiting") router.replace(`/lobby/${code}`); }, [phase, router, code]);
  useEffect(() => { if (deadline && seconds === 0) void refresh(); }, [deadline, seconds, refresh]);
  useGameAudio(data, round, seconds);
  const completed = data?.rounds.filter(round => round.status === "completed") ?? [];
  return <GameShell back={false}>{!data ? <section className="lobby-empty"><span className="placeholder-icon"><Zap size={32} /></span><h1>{error ? "Не успеавме да ја отвориме играта" : "Се враќаме во игра..."}</h1><p role={error ? "alert" : "status"}>{error || "Ги вчитуваме тековната рунда и зачуваните одговори."}</p><div className="empty-actions"><button className="small-button" onClick={retry}><RotateCw size={17} /> Обиди се повторно</button><Link href="/join" className="small-button">Приклучи се повторно</Link><Link href="/" className="game-back">Почетна</Link></div></section> : <div className="play-screen">
    <div className="game-round-heading"><Link className="game-room-code" href={`/lobby/${code}`}>Соба {code}</Link><span>Рунда <strong>{data.room.current_round}</strong> / {data.room.rounds_count}</span><span className={`connection-state ${connected ? "live" : "reconnecting"}`} role="status"><span />{connected ? "Поврзано" : "Повторно се поврзуваме"}</span></div>
    {error && <div className="connection-notice" role="alert">{error}<button className="text-button" onClick={retry}>Поврзи повторно</button></div>}
    {data.room.status === "closed" ? <section className="lobby-empty"><h1>Собата е затворена.</h1><Link className="back-link" href="/">Назад кон почетна</Link></section> : phase === "roulette" ? <Roulette seconds={seconds} /> : phase === "active" && round?.letter ? <>
      <div className="round-banner"><div className="active-letter"><span>Буквата е</span><strong>{round.letter}</strong></div><div className={`round-clock ${seconds<=5 ? "urgent" : ""}`}><span><Clock3 size={17} /> Време за размислување</span><strong aria-label={`Преостануваат ${seconds} секунди`}>{String(Math.floor(seconds/60)).padStart(2,"0")}<i>:</i>{String(seconds%60).padStart(2,"0")}</strong><span>{data.room.game_mode === "stop" ? "Класичен СТОП" : "Режим на време"}</span></div></div>
      <div className="timer-track" role="progressbar" aria-label="Преостанато време" aria-valuemin={0} aria-valuemax={data.room.round_duration} aria-valuenow={seconds}><div style={{ transform: `scaleX(${Math.min(1,seconds/data.room.round_duration)})` }} /></div>
      {seconds === 0 && <p className="connection-notice" role="status">Времето истече! Одговорите се заклучени. Ја потврдуваме рундата...</p>}
      <AnswerForm key={round.id} round={round} categories={data.categories} saved={data.answers.find(answer=>answer.round_id===round.id)} seconds={seconds} mode={data.room.game_mode} refresh={refresh} />
    </> : phase === "intermission" && round ? <section className="intermission-stage"><div className="intermission-heading"><span className="result-symbol"><Check size={30} /></span><div><p className="section-kicker">Кратка пауза</p><h1>Рундата заврши!</h1><p>{round.completion_reason === "stop" ? "СТОП! Играч ја заврши рундата." : "Времето истече!"} Одговорите се заклучени.</p></div></div><div className="intermission-next"><div><strong>{round.round_number < data.room.rounds_count ? `Следна е рунда ${round.round_number+1}` : "Сите рунди се завршени"}</strong><p>{round.round_number < data.room.rounds_count ? "Следната рунда започнува наскоро." : "Наскоро ќе го видиш својот преглед."}</p></div><span>{seconds}<small>сек.</small></span></div><h2>Твоите зачувани одговори · {round.letter}</h2><OwnAnswers data={data} round={round} /><p className="field-hint">Одговорите сè уште не се проверени. Поени не се пресметуваат во оваа верзија.</p></section> : phase === "completed" ? <section className="completion-stage"><span className="completion-symbol"><Flag size={35} /></span><p className="section-kicker">Одлична дружба. Нови предизвици.</p><h1>Играта заврши!</h1><p>Завршени рунди: <strong>{completed.length}</strong> / {data.room.rounds_count}</p><p className="field-hint">Ова е преглед на твоите одговори. Проверка и бодување ќе бидат додадени подоцна.</p><div className="round-history">{completed.map(round => <details key={round.id}><summary><span>Рунда {round.round_number} <b>{round.letter}</b></span><span>{round.completion_reason === "stop" ? "СТОП" : "Времето истече"}</span></summary><OwnAnswers data={data} round={round} /></details>)}</div><Link href="/" className="back-link">Назад кон почетна <ArrowRight size={18} /></Link></section> : <p role="status" className="connection-notice">Ја подготвуваме играта...</p>}
  </div>}</GameShell>;
}
