import { Lobby } from "@/features/lobby/lobby";
import { normalizeCode } from "@/features/lobby/model";
export const metadata = { title: "Соба за игра | Брза Географија" };
export default async function LobbyPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <Lobby key={normalizeCode(code)} code={normalizeCode(code)} />;
}
