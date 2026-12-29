import { Game } from "@/features/game/game";
import { normalizeCode } from "@/features/lobby/model";
export const metadata = { title: "Игра во тек | Брза Географија" };
export default async function GamePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <Game key={normalizeCode(code)} code={normalizeCode(code)} />;
}
