"use client";
import { useEffect, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getBrowserClient } from "@/lib/supabase/browser";
import { lobbyError, validCode, type LobbySnapshot } from "./model";
export function useLobby(code: string) {
  const [data, setData] = useState<LobbySnapshot | null>(null);
  const [userId, setUserId] = useState("");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<"connecting" | "live" | "reconnecting">("connecting");
  const [online, setOnline] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let channel: RealtimeChannel | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let refresh: (() => Promise<void>) | undefined;
    let unsubscribeAuth: (() => void) | undefined;
    async function initialize() {
      try {
        if (!validCode(code)) throw new Error("INVALID_CODE");
        const supabase = getBrowserClient();
        const session = await supabase.auth.getSession();
        if (session.error) throw session.error;
        if (!session.data.session) throw new Error("MEMBERSHIP_REQUIRED");
        const currentUser = session.data.session.user.id;
        if (disposed) return;
        setUserId(currentUser);
        let fetching = false;
        let pending = false;
        let current: LobbySnapshot | null = null;
        refresh = async () => {
          if (disposed) return;
          if (fetching) { pending = true; return; }
          fetching = true;
          try {
            const result = await supabase.rpc("get_lobby", { p_code: code });
            if (result.error) throw result.error;
            if (disposed) return;
            if (!result.data) { setData(null); setError(lobbyError(new Error("MEMBERSHIP_REQUIRED"))); return; }
            current = result.data as LobbySnapshot;
            setData(current); setError("");
          } catch (error) { if (!disposed) { setError(lobbyError(error)); setConnection("reconnecting"); } }
          finally { fetching = false; if (pending && !disposed) { pending = false; void refresh?.(); } }
        };
        await refresh();
        if (disposed || !current) return;
        const snapshot = current as LobbySnapshot;
        await supabase.realtime.setAuth(session.data.session.access_token);
        if (disposed) return;
        channel = supabase.channel(`lobby:${snapshot.room.id}`, { config: { private: true, presence: { key: currentUser } } })
          .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${snapshot.room.id}` }, () => { void refresh?.(); })
          .on("presence", { event: "sync" }, () => { if (!disposed && channel) setOnline(Object.keys(channel.presenceState())); })
          .subscribe(status => {
            if (disposed) return;
            if (status === "SUBSCRIBED") {
              setConnection("live");
              void channel?.track({ connected: true });
              void refresh?.();
            } else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) { setConnection("reconnecting"); setOnline([]); }
          });
        const { data: authListener } = supabase.auth.onAuthStateChange((event, nextSession) => {
          if (disposed) return;
          if (event === "SIGNED_OUT" || (nextSession && nextSession.user.id !== currentUser)) {
            setData(null); setError(lobbyError(new Error("AUTH_REQUIRED")));
            if (channel) void supabase.removeChannel(channel);
          }
        });
        unsubscribeAuth = () => authListener.subscription.unsubscribe();
        // Reconcile missed events and changes made while the tab was asleep.
        timer = setInterval(() => { void refresh?.(); }, 15000);
      } catch (error) { if (!disposed) setError(lobbyError(error)); }
    }
    const recover = () => { void refresh?.(); };
    const offline = () => { setConnection("reconnecting"); setOnline([]); };
    window.addEventListener("online", recover);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", recover);
    void initialize();
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      unsubscribeAuth?.();
      window.removeEventListener("online", recover);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", recover);
      if (channel) void getBrowserClient().removeChannel(channel);
    };
  }, [code, attempt]);
  return { data, userId, error, connection, online, retry: () => { setError(""); setConnection("connecting"); setAttempt(value => value + 1); } };
}
