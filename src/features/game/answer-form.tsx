"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, CloudUpload, Octagon, RotateCw } from "lucide-react";
import { getBrowserClient } from "@/lib/supabase/browser";
import { AnswerDraft } from "./answer-draft";
import { answersFilled, type Round, type SavedAnswers } from "./model";
import type { Category } from "@/features/lobby/model";
export function AnswerForm({ round, categories, saved, seconds, mode, refresh }: { round: Round; categories: Category[]; saved?: SavedAnswers; seconds: number; mode: "stop" | "timed"; refresh: () => Promise<void> }) {
  const [store] = useState(() => new AnswerDraft(saved, async (revision, answers, stop) => {
    const result = await getBrowserClient().rpc("save_answers", { p_round_id: round.id, p_expected_revision: revision, p_answers: answers, p_stop: stop });
    if (result.error) throw result.error;
    return result.data;
  }, () => { void refresh(); }));
  const draft = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => { store.reconcile(saved); }, [saved, store]);
  useEffect(() => {
    const recover = () => { void store.flush(); };
    window.addEventListener("online", recover);
    return () => { window.removeEventListener("online", recover); };
  }, [store]);
  const disposal = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Strict Mode remounts effects. The store is owned by this round instance; the
  // delayed disposal is cancelled when the same instance immediately reconnects.
  useEffect(() => { if (disposal.current) clearTimeout(disposal.current); return () => { disposal.current = setTimeout(() => store.dispose(), 0); }; }, [store]);
  const locked = seconds <= 0 || draft.stopping || draft.status === "closed";
  const filled = answersFilled(categories, draft.answers);
  const statusText = { saved: "Одговорите се зачувани", dirty: "Има незачувани промени", saving: "Се зачувува...", error: "Проблем со зачувување", conflict: "Промени во друг таб", closed: "Одговорите се заклучени" };

  return <section aria-label="Твоите одговори" className="answer-section">
    <div className="answer-heading"><h2>Твоите одговори</h2><span className={`save-status ${draft.status}`} role="status">{draft.status === "saved" ? <Check size={15} /> : <CloudUpload size={15} />}{statusText[draft.status]}</span></div>
    <p className="field-hint">Зачувуваме додека пишуваш. Твоите одговори се видливи само за тебе.</p>
    <div className="answer-grid">{categories.map((category,index) => <div className="answer-field" key={category.id}><label htmlFor={`answer-${category.id}`}><span>{String(index+1).padStart(2,"0")}</span>{category.name}</label><input id={`answer-${category.id}`} value={draft.answers[category.id] ?? ""} maxLength={100} disabled={locked} autoComplete="off" spellCheck={false} placeholder={`На буквата ${round.letter}...`} onChange={event => store.change(category.id,event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); const next = categories[(index+1)%categories.length]; document.getElementById(`answer-${next.id}`)?.focus(); } }} /></div>)}</div>
    {draft.error && <div className="form-error" role="alert"><p>{draft.error}</p>{draft.status === "conflict" ? <button className="small-button" onClick={store.acceptRemote}>Вчитај ги зачуваните одговори</button> : <button className="small-button" disabled={locked} onClick={() => { void store.flush(); }}><RotateCw size={16} /> Обиди се повторно</button>}</div>}
    <div className="round-controls">{mode === "stop" ? <><button className="stop-button" disabled={!filled || locked || draft.status === "conflict"} onClick={() => { void store.flush(true); }}><Octagon size={22} />{draft.stopping ? "Се испраќа..." : "СТОП!"}</button><p>{filled ? "Подготвен? СТОП ги зачувува последните одговори и ја завршува рундата." : "Пополнете ги сите категории за СТОП."}</p></> : <p>Режим на време · Пишувај до крајот на одбројувањето.</p>}</div>
  </section>;
}
