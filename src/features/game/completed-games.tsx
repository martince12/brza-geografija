"use client";
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getBrowserClient } from '@/lib/supabase/browser';
import { getSupabaseConfig } from '@/lib/supabase/config';

type CompletedGame = { code: string; match_id: string; created_at: string; rounds_count: number; validated_rounds: number };
export function CompletedGames() {
  const [games, setGames] = useState<CompletedGame[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let disposed = false;
    if (!getSupabaseConfig()) return;
    const client = getBrowserClient();
    async function load() {
      const { data: { session } } = await client.auth.getSession();
      if (disposed) return;
      if (!session) { setGames([]); return; }
      const result = await client.rpc('list_completed_games');
      if (!disposed) { setGames(result.error ? [] : result.data ?? []); setError(!!result.error); }
    }
    void load().catch(() => { if (!disposed) setError(true); });
    const { data } = client.auth.onAuthStateChange(() => { if (!disposed) { setGames([]); setTimeout(() => { if (!disposed) void load().catch(() => setError(true)); }, 0); } });
    return () => { disposed = true; data.subscription.unsubscribe(); };
  }, []);
  if (!games.length && !error) return null;
  return <section className="completed-games" aria-labelledby="completed-games-title"><h2 id="completed-games-title">Мои завршени игри</h2>
    {error ? <p>Не успеавме да ја вчитаме историјата. Обиди се повторно со освежување на страницата.</p> : <ul>{games.map(game => <li key={game.match_id}><Link href={`/game/${game.code}?match=${game.match_id}`}><strong>Игра {game.code} · {new Date(game.created_at).toLocaleString("mk-MK")}</strong><span>{game.validated_rounds === game.rounds_count ? 'Конечни резултати' : `Проверени ${game.validated_rounds}/${game.rounds_count} рунди`}</span></Link></li>)}</ul>}
    <p>Достапни во овој прелистувач додека е зачувана твојата гостинска сесија.</p>
  </section>;
}
