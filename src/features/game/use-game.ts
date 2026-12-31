"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getBrowserClient } from "@/lib/supabase/browser";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { gameError, type GameSnapshot, type ServerClock } from "./model";
export function useGame(code: string, matchId?: string) {
  const [data, setData] = useState<GameSnapshot | null>(null);
  const [clock, setClock] = useState<ServerClock>({ serverTime: 0, receivedAt: 0 });
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => refreshRef.current(), []);
  const retry = useCallback(() => { setAttempt(value => value + 1); }, []);
  useEffect(() => {
    let disposed = false, running = false, queued = false;
    let channel: RealtimeChannel | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    let unsubscribe: (() => void) | undefined;
    async function initialize() {
      try {
        const supabase = getBrowserClient();
        const session = await supabase.auth.getSession();
        if (session.error) throw session.error;
        if (!session.data.session) throw new Error("AUTH_REQUIRED");
        const userId = session.data.session.user.id;
        let current: GameSnapshot | null = null;
        let completedMatch = matchId;
        refreshRef.current = async () => {
          if (disposed) return;
          if (running) { queued = true; return; }
          running = true;
          const sentAt = performance.now();
          try {
            const result = completedMatch
              ? await supabase.rpc("get_match", { p_code: code, p_match: completedMatch })
              : await supabase.rpc("get_game", { p_code: code });
            if (disposed) return;
            if (result.error) throw result.error;
            if (!result.data) throw new Error("MEMBERSHIP_REQUIRED");
            current = result.data;
            if (current.room.game_phase === 'completed') completedMatch = current.room.match_id;
            const receivedAt = performance.now();
            // NTP-style midpoint estimate; elapsed time then uses a monotonic clock.
            setClock({ serverTime: Date.parse(current.server_now) + (receivedAt - sentAt) / 2, receivedAt });
            setData(current); setError(""); setConnected(true);
          } catch (error) {
            if (!disposed) {
              setError(gameError(error)); setConnected(false);
              if (error && typeof error === "object" && "message" in error && /MEMBERSHIP_REQUIRED|AUTH_REQUIRED/.test(String(error.message))) setData(null);
            }
          } finally { running = false; if (queued && !disposed) { queued = false; void refreshRef.current(); } }
        };
        await refreshRef.current();
        if (disposed) return;
        // Polling remains active even if the first snapshot or WebSocket fails.
        let lastCompletedPoll = 0;
        interval = setInterval(() => {
          if (current?.room.status === 'completed') {
            // Terminal failures need operator recovery, not an endless spinner/poll.
            if (current.validation?.final || current.validation?.stalled) return;
            if (Date.now() - lastCompletedPoll < 15000) return;
            lastCompletedPoll = Date.now();
          }
          void refreshRef.current();
        }, 2000);
        if (current) {
          const snapshot = current as GameSnapshot;
          await supabase.realtime.setAuth(session.data.session.access_token);
          if (disposed) return;
          channel = supabase.channel(`lobby:${snapshot.room.id}`, { config: { private: true } })
            .on("presence", { event: "sync" }, () => { /* No opponent activity is shown during gameplay. */ })
            .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${snapshot.room.id}` }, () => { void refreshRef.current(); })
            .subscribe(status => { if (status === "SUBSCRIBED") void refreshRef.current(); });
        }
        const auth = supabase.auth.onAuthStateChange((event, next) => {
          if (!disposed && (event === "SIGNED_OUT" || (next && next.user.id !== userId))) {
            setData(null); setError(gameError(new Error("AUTH_REQUIRED"))); setConnected(false);
            disposed = true;
            if (interval) clearInterval(interval);
            if (channel) void supabase.removeChannel(channel);
          }
        });
        unsubscribe = () => auth.data.subscription.unsubscribe();
      } catch (error) { if (!disposed) { setError(gameError(error)); setConnected(false); } }
    }
    const recover = () => { void refreshRef.current(); };
    const offline = () => setConnected(false);
    window.addEventListener("online", recover); window.addEventListener("focus", recover); window.addEventListener("offline", offline);
    void initialize();
    return () => {
      disposed = true; if (interval) clearInterval(interval); unsubscribe?.();
      window.removeEventListener("online", recover); window.removeEventListener("focus", recover); window.removeEventListener("offline", offline);
      if (channel) void getBrowserClient().removeChannel(channel);
    };
  }, [code, matchId, attempt]);
  return { data, clock, error, connected, refresh, retry };
}
