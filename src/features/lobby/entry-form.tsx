"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, DoorOpen, Plus, UserRound } from "lucide-react";
import { STORAGE_KEYS, validateNickname } from "@/constants/game";
import { usePersistentValue } from "@/hooks/use-persistent-value";
import { ensureGuest, getBrowserClient } from "@/lib/supabase/browser";
import { getSupabaseConfig } from "@/lib/supabase/config";
import { useAudio } from "@/components/settings/audio-provider";
import { ConfigEditor } from "./config-editor";
import { GameShell } from "./game-shell";
import { configArgs, DEFAULT_CONFIG, lobbyError, normalizeCode, validCode, validateConfig } from "./model";
export function EntryForm({ mode }: { mode: "create" | "join" }) {
  const router = useRouter();
  const { play } = useAudio();
  const [nickname, setNickname] = usePersistentValue(STORAGE_KEYS.nickname, "");
  const [code, setCode] = useState("");
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const requestId = useRef<string | null>(null);
  const [error, setError] = useState("");
  const create = mode === "create";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const invalid = validateNickname(nickname) || (create ? validateConfig(config) : !validCode(code) ? lobbyError(new Error("INVALID_CODE")) : null);
    if (invalid) { setError(invalid); return; }
    inFlight.current = true; setBusy(true); setError(""); play();
    try {
      await ensureGuest();
      const supabase = getBrowserClient();
      requestId.current ??= crypto.randomUUID();
      const result = create
        ? await supabase.rpc("create_room", { p_request_id: requestId.current, p_nickname: nickname.trim(), ...configArgs(config) })
        : await supabase.rpc("join_room", { p_code: normalizeCode(code), p_nickname: nickname.trim() });
      if (result.error) throw result.error;
      if (typeof result.data !== "string" || !validCode(result.data)) throw new Error("CONNECTION_FAILURE");
      setNickname(nickname.trim());
      router.push(`/lobby/${result.data}`);
    } catch (error) { setError(lobbyError(error)); setBusy(false); inFlight.current = false; }
  }
  return <GameShell><div className={`entry-page ${create ? "" : "join-page"}`}>
    <div className="game-title"><span className="section-kicker">{create ? "Твоја соба. Твои правила." : "Екипата те чека."}</span><h1>{create ? "Креирај игра" : "Приклучи се на игра"}<span>.</span></h1><p>{create ? "Намести го предизвикот и покани ги пријателите." : "Внеси го кодот од домаќинот и заземи го своето место."}</p></div>
    {!getSupabaseConfig() && <p className="connection-notice" role="status">Поврзувањето со играта сè уште не е поставено. Можеш да ги разгледаш опциите, но собите моментално не се достапни.</p>}
    <form className="setup-panel" onSubmit={submit} noValidate aria-busy={busy}>
      <div className="entry-nickname"><label htmlFor="player-nickname">Твојот прекар</label><div className="nickname-input"><UserRound size={20} /><input id="player-nickname" autoComplete="nickname" placeholder="Внеси прекар..." maxLength={20} value={nickname} disabled={busy} onChange={e => setNickname(e.target.value)} /></div></div>
      {create ? <ConfigEditor value={config} onChange={setConfig} disabled={busy} /> : <div className="room-code-field"><label htmlFor="room-code">Код на собата</label><input id="room-code" className="room-code-input" placeholder="ABC123" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={6} value={code} disabled={busy} onChange={e => setCode(normalizeCode(e.target.value))} aria-describedby="code-hint" /><p id="code-hint" className="field-hint">6 латинични букви или бројки. Големината на буквите не е важна.</p></div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="action-button action-primary entry-submit" disabled={busy}>{create ? <Plus size={23} /> : <DoorOpen size={23} />}<strong>{busy ? "Се поврзуваме..." : create ? "Создај соба" : "Влези во собата"}</strong><ArrowRight size={21} /></button>
      <p className="form-footnote">Без регистрација. Само прекар и добра дружба.</p>
    </form></div></GameShell>;
}
