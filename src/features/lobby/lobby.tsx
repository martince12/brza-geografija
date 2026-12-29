"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Clock3, Copy, Crown, LogOut, Pencil, RotateCw, Users, Zap } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useAudio } from "@/components/settings/audio-provider";
import { ConfigEditor } from "./config-editor";
import { GameShell } from "./game-shell";
import { configArgs, configFromSnapshot, lobbyError, validateConfig, type LobbySnapshot } from "./model";
import { useLobby } from "./use-lobby";
function EditSettings({ snapshot, onClose, onSaved }: { snapshot: LobbySnapshot; onClose: () => void; onSaved: () => void }) {
  const [config, setConfig] = useState(() => configFromSnapshot(snapshot));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  async function save() {
    if (saving.current) return;
    const invalid = validateConfig(config);
    if (invalid) { setError(invalid); return; }
    saving.current = true; setBusy(true); setError("");
    try {
      const { error } = await getBrowserClient().rpc("update_room", { p_room_id: snapshot.room.id, ...configArgs(config) });
      if (error) throw error;
      onSaved(); onClose();
    } catch (error) { setError(lobbyError(error)); }
    finally { saving.current = false; setBusy(false); }
  }
  return <Dialog open title="Поставки на собата" onClose={() => { if (!busy) onClose(); }}><p className="dialog-intro">Промените важат за целата екипа.</p><ConfigEditor value={config} onChange={setConfig} disabled={busy} />{error && <p role="alert" className="form-error">{error}</p>}<button className="action-button action-primary entry-submit" disabled={busy} onClick={save}><Check size={20} /><strong>{busy ? "Се зачувува..." : "Зачувај промени"}</strong></button></Dialog>;
}
export function Lobby({ code }: { code: string }) {
  const { data, userId, error, connection, online, retry } = useLobby(code);
  const router = useRouter();
  const { play } = useAudio();
  const [editing, setEditing] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leaveInFlight = useRef(false);
  const [actionError, setActionError] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const isHost = data?.room.host_id === userId;
  const [readyBusy, setReadyBusy] = useState(false);
  const readyRequest = useRef(false);
  const isReady = data?.players.find(player => player.user_id === userId)?.is_ready ?? false;
  useEffect(() => { if (data?.room.status === "playing" || data?.room.status === "completed") router.replace(`/game/${code}`); }, [data?.room.status, router, code]);
  async function toggleReady() {
    if (!data || readyRequest.current) return;
    readyRequest.current = true; setReadyBusy(true); setActionError("");
    try {
      const { error } = await getBrowserClient().rpc("set_ready", { p_room_id: data.room.id, p_ready: !isReady });
      if (error) throw error;
      play(); retry();
    } catch (error) { setActionError(lobbyError(error)); }
    finally { readyRequest.current = false; setReadyBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopyMessage("Кодот е копиран!"); play(); }
    catch { codeInput.current?.select(); setCopyMessage("Кодот е избран. Копирај го рачно."); }
  }
  async function leave() {
    if (!data || leaveInFlight.current) return;
    leaveInFlight.current = true; setLeaving(true); setActionError("");
    try {
      const { error } = await getBrowserClient().rpc("leave_room", { p_room_id: data.room.id });
      if (error) throw error;
      router.replace("/");
    } catch (error) { setActionError(lobbyError(error)); setLeaving(false); leaveInFlight.current = false; }
  }
  return <GameShell back={false}>{!data ? <section className="lobby-empty"><span className="placeholder-icon"><Users size={32} /></span><h1>{error ? "Не успеавме да ја отвориме собата" : "Ја подготвуваме собата..."}</h1><p role={error ? "alert" : "status"}>{error || "Го проверуваме твоето место во екипата."}</p><div className="empty-actions">{error && <button className="small-button" onClick={retry}><RotateCw size={17} /> Обиди се повторно</button>}<Link href="/join" className="small-button">Приклучи се со код</Link><Link href="/" className="game-back">Почетна</Link></div></section> : <div className="lobby-page">
    <div className="lobby-heading"><div className="game-title"><span className="section-kicker">{data.room.status === "waiting" ? "Предизвикот започнува со екипа" : "Статус на собата"}</span><h1>{data.room.status === "waiting" ? "Собери ја екипата" : data.room.status === "closed" ? "Собата е затворена" : "Играта е започната"}<span>.</span></h1><p>{isHost ? "Ти си домаќинот. Сподели го кодот и намести ја играта." : "Твоето место е тука. Почекај ја останатата екипа."}</p></div><div className={`connection-state ${connection}`} role="status"><span />{connection === "live" ? "Поврзано во живо" : connection === "connecting" ? "Се поврзуваме..." : "Повторно се поврзуваме..."}</div></div>
    {error && <div className="connection-notice" role="alert">{error} <button className="text-button" onClick={retry}>Поврзи повторно</button></div>}
    <div className="lobby-grid"><section className="crew-panel" aria-labelledby="crew-title">
      <div className="invite-code"><label htmlFor="invite-code">Код за твојата екипа</label><div><input ref={codeInput} id="invite-code" readOnly value={data.room.code} aria-label="Код на собата" /><button onClick={copy} className="icon-button" aria-label="Копирај код"><Copy size={21} /></button></div><p aria-live="polite">{copyMessage || "Сподели го кодот со пријателите."}</p></div>
      <div className="crew-heading"><h2 id="crew-title"><Users size={20} /> Играчите</h2><span>{data.players.length}<small>/{data.room.max_players}</small></span></div>
      <ul className="player-list">{data.players.map((player, index) => <li key={player.id}><span className={`player-avatar avatar-${index % 4}`}>{player.nickname.slice(0,1).toUpperCase()}</span><div><strong>{player.nickname}{player.user_id === userId && <small> (ти)</small>}</strong><span className="ready-label">{player.is_ready ? "✓ Подготвен" : "Се подготвува"}</span><span className="player-status">{online.includes(player.user_id) ? "Поврзан" : "Врската се проверува · местото е зачувано"}</span></div>{player.user_id === data.room.host_id && <span className="host-badge"><Crown size={14} /> Домаќин</span>}</li>)}</ul>
      {data.players.length < data.room.max_players && <div className="waiting-place"><PlusPlaceholder /> Има место за уште {data.room.max_players - data.players.length} играчи</div>}
      <p className="field-hint presence-note">Ознаките за поврзаност се информативни. Прекинот на врската не го брише твоето место.</p>
    </section><section className="lobby-settings" aria-labelledby="settings-title"><div className="panel-heading"><h2 id="settings-title">План за играта</h2>{isHost && data.room.status === "waiting" && <button className="small-button" onClick={() => { play(); setEditing(true); }}><Pencil size={15} /> Измени</button>}</div>
      <div className="game-stats"><div><RotateCw size={20} /><strong>{data.room.rounds_count}</strong><span>рунди</span></div><div><Clock3 size={20} /><strong>{data.room.round_duration}<small> сек.</small></strong><span>по рунда</span></div><div><Zap size={20} /><strong>{data.room.game_mode === "stop" ? "СТОП" : "На време"}</strong><span>{data.room.game_mode === "stop" ? "класичен режим" : "временски режим"}</span></div></div>
      <div className="category-heading"><h3>Избрани категории</h3><span>{data.categories.length}</span></div><ol className="selected-categories">{data.categories.map((category,index) => <li key={category.id}><span>{String(index+1).padStart(2,"0")}</span>{category.name}</li>)}</ol>
      {!isHost && <p className="field-hint">Само домаќинот може да ги менува поставките.</p>}
      {data.room.status === "waiting" && <div className="ready-panel"><button className={`ready-button ${isReady ? "is-ready" : ""}`} aria-pressed={isReady} disabled={readyBusy} onClick={toggleReady}><Check size={20} />{readyBusy ? "Се потврдува..." : isReady ? "Не сум подготвен" : "Подготвен сум"}</button><p>{data.players.filter(player => player.is_ready).length} / {data.players.length} подготвени. Играта започнува автоматски кога сите се подготвени (најмалку 2 играчи).</p><p>Промена на поставките ја поништува подготвеноста.</p>{actionError && <p className="form-error" role="alert">{actionError}</p>}</div>}
    </section></div><div className="lobby-bottom"><p>Освежи слободно — твоето место останува зачувано.</p><button className="leave-button" onClick={() => { setActionError(""); setConfirmLeave(true); }}><LogOut size={17} /> Напушти ја собата</button></div>
    {editing && isHost && data.room.status === "waiting" && <EditSettings snapshot={data} onClose={() => setEditing(false)} onSaved={retry} />}
    <Dialog open={confirmLeave} title="Ја напушташ собата?" onClose={() => { if (!leaving) setConfirmLeave(false); }}><p className="dialog-intro">{isHost && data.players.length > 1 ? "Следниот најрано приклучен играч ќе стане домаќин." : data.players.length === 1 ? "Ти си последниот играч. Собата ќе се затвори." : "Твоето место ќе се ослободи. Можеш повторно да се приклучиш ако има место."}</p>{actionError && <p role="alert" className="form-error">{actionError}</p>}<div className="empty-actions"><button className="small-button" disabled={leaving} onClick={() => setConfirmLeave(false)}>Остани во собата</button><button className="leave-button" disabled={leaving} onClick={leave}>{leaving ? "Излегуваме..." : "Напушти"}</button></div></Dialog>
  </div>}</GameShell>;
}
function PlusPlaceholder() { return <span aria-hidden="true">＋</span>; }
