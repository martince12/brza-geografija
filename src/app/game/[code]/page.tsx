import { Game } from "@/features/game/game";
import { normalizeCode } from "@/features/lobby/model";
export const metadata = { title: "Игра во тек | Брза Географија" };
export default async function GamePage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ match?: string | string[] }> }) {
  const { code } = await params;
  const query = await searchParams;
  const matchId = typeof query.match === 'string' ? query.match : undefined;
  return <Game key={`${normalizeCode(code)}:${matchId ?? ''}`} code={normalizeCode(code)} matchId={matchId} />;
}
