"use client";
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getBrowserClient } from '@/lib/supabase/browser';
import { lobbyError, type Room } from '@/features/lobby/model';

export function PlayAgain({ room }: { room: Room }) {
  const router = useRouter();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function replay() {
    if (pending.current || !room.match_id) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const result = await getBrowserClient().rpc('play_again', { p_room: room.id, p_match: room.match_id });
      if (result.error) throw result.error;
      router.push(`/lobby/${result.data}`);
    } catch (error) { setError(lobbyError(error)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <div><button type="button" className="small-button" disabled={busy || !room.match_id} onClick={() => void replay()}>{busy ? 'Се враќаме...' : 'Играј повторно'}</button>{error && <p role="alert" className="form-error">{error}</p>}</div>;
}
