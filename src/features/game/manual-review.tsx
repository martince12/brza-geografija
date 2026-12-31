"use client";
import { useRef, useState } from 'react';
import { getBrowserClient } from '@/lib/supabase/browser';
import type { GameSnapshot, ManualReviewPlayer, Round } from './model';

function reviewError(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  if (message.includes('REVISION_CONFLICT')) return 'Поените се променија. Провери ги ажурираните вредности и обиди се повторно.';
  if (message.includes('SCORES_INCOMPLETE')) return 'Додели поени на секој непразен одговор пред потврда.';
  if (/PLAYER_ACTIVE|HOST_ACTIVE/.test(message)) return 'Играчот е повторно активен. Почекај или побарај негова потврда.';
  if (message.includes('REVIEW_CLOSED')) return 'Рундата е веќе заклучена. Го вчитуваме тековниот преглед.';
  return 'Промената не е потврдена. Провери ја врската и обиди се повторно.';
}
export function ManualReview({ data, round, refresh, readOnly = false }: { data: GameSnapshot; round: Round; refresh: () => Promise<void>; readOnly?: boolean }) {
  const players = (data.manual_reviews ?? []).filter(player => player.round_id === round.id);
  const own = players.find(player => player.user_id === data.viewer_id);
  const host = players.find(player => player.user_id === data.room.host_id);
  const isHost = data.viewer_id === data.room.host_id;
  const locked = readOnly || round.scoring_status === 'completed';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function act(operation: () => PromiseLike<{ error: unknown }>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try { const result = await operation(); if (result.error) throw result.error; }
    catch (error) { setError(reviewError(error)); }
    finally { await refresh(); pending.current = false; setBusy(false); }
  }
  function score(player: ManualReviewPlayer, category: string, points: number) {
    void act(() => getBrowserClient().rpc('set_manual_score', { p_round: round.id, p_user: player.user_id, p_category: category, p_points: points, p_revision: player.revision }));
  }
  function resolve(player: ManualReviewPlayer) {
    if (!window.confirm(`Да потврдиш за ${player.nickname}? Недоделените одговори ќе добијат 0 поени. Ако ова е последната потврда, рундата веднаш ќе се заклучи.`)) return;
    void act(() => getBrowserClient().rpc('resolve_absent_reviewer', { p_round: round.id, p_user: player.user_id, p_revision: player.revision }));
  }
  return <section className="manual-review" aria-label={`Преглед на рунда ${round.round_number}`}>
    {!locked && <><p className="section-kicker">Споредете · Договорете се · Потврдете</p><h1>Проверка на рундата</h1><p>Одговорите се заклучени. Секој играч ги оценува само своите одговори.</p><div className="score-legend"><span><b>0</b> Неточен / празен</span><span><b>5</b> Точен дупликат</span><span><b>10</b> Точен уникатен</span><span><b>20</b> Единствен точен</span></div></>}
    <div className="review-players" aria-label="Поени и потврди">{players.map(player => <div key={player.user_id} className={player.user_id === data.viewer_id ? 'is-me' : ''}><strong>{player.nickname}{player.user_id === data.viewer_id && ' (ти)'}{player.user_id === data.room.host_id && ' · домаќин'}</strong><span>{player.total} поени</span>{!locked && <small>{player.confirmed ? player.host_confirmed ? 'Потврдено од домаќин · отсутен' : 'Потврдено' : 'Без потврда'}</small>}{!locked && isHost && player.user_id !== data.viewer_id && player.absent && !player.confirmed && <button type="button" className="small-button" disabled={busy} onClick={() => resolve(player)}>Потврди за отсутен играч</button>}</div>)}</div>
    <div className="review-categories">{data.categories.map(category => <section className="review-category" key={category.id}><h2>{category.name}</h2><div className="review-category-players">{players.map(player => {
      const answer = player.scores.find(score => score.category_id === category.id);
      if (!answer) return null;
      const editable = !locked && player.user_id === data.viewer_id;
      return <div className="review-answer" key={player.user_id}><strong>{player.nickname}</strong><p>{answer.empty ? 'Без одговор' : answer.answer}</p>{editable ? <div className="score-options" role="group" aria-label={`${category.name} · ${player.nickname} · поени`}>{[0,5,10,20].map(points => <button type="button" key={points} aria-pressed={answer.points === points} aria-label={`${points} поени`} disabled={busy || answer.empty} onClick={() => score(player,category.id,points)}>{points}</button>)}</div> : <span className="review-points">{answer.points === null ? 'Без оценка' : `${answer.points} поени`}</span>}</div>;
    })}</div></section>)}</div>
    {!locked && <div className="review-confirmation">{error && <p role="alert" className="form-error">{error}</p>}{own && <><p aria-live="polite">Твој збир: <strong>{own.total} поени</strong>{own.confirmed ? ' · Потврдено' : ''}</p><button type="button" className="action-button action-primary" disabled={busy || !!own.confirmed || own.scores.some(score => score.points === null)} onClick={() => void act(() => getBrowserClient().rpc('confirm_manual_scores', { p_round: round.id, p_revision: own.revision }))}>{busy ? 'Зачувуваме...' : own.confirmed ? 'Потврдено' : 'Потврди'}</button><p className="field-hint">Додели поени на секој одговор. Промена на поени ја поништува потврдата. Следната рунда започнува кога сите ќе потврдат.</p></>}
      {!isHost && host?.absent && <button type="button" className="small-button" disabled={busy} onClick={() => { if (window.confirm('Домаќинот е отсутен. Да ја преземеш улогата за да продолжи играта?')) void act(() => getBrowserClient().rpc('take_over_review_host', { p_round: round.id })); }}>Преземи домаќинство</button>}
      <p className="field-hint">По 90 секунди неактивност, домаќинот може да потврди за отсутен играч. Недоделените поени стануваат 0. Ако домаќинот е отсутен, друг играч може да ја преземе улогата.</p>
    </div>}
  </section>;
}
