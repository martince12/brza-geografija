import type { Category, Room } from "@/features/lobby/model";
export type GamePhase = "waiting" | "roulette" | "active" | "intermission" | "review" | "completed";
export type Round = {
  id: string; room_id: string; round_number: number; status: "roulette" | "active" | "completed";
  letter: string | null; starts_at: string; ends_at: string; completed_at: string | null;
  completion_reason: "stop" | "timeout" | null; stopped_by: string | null; intermission_ends_at: string | null;
  validation_status: "pending" | "processing" | "completed" | "failed"; scoring_status: "pending" | "completed";
};
export type Answers = Record<string, string>;
export type SavedAnswers = { round_id: string; user_id: string; answers: Answers; revision: number; updated_at: string; validation_status: string; scoring_status: string };
export type AnswerResult = { round_id: string; category_id: string; valid: boolean; points: number };
export type Standing = { nickname: string; points: number; rank: number; is_me: boolean };
export type ValidationProgress = { final: boolean; completed: number; stalled: boolean; state?: 'pending' | 'delayed' | 'failed' | 'completed' };
export type ManualReviewPlayer = { round_id: string; user_id: string; nickname: string; revision: number; confirmed: boolean | null; host_confirmed: boolean; absent: boolean; total: number; scores: { category_id: string; answer: string; points: number | null; empty: boolean }[] };
export type GameSnapshot = {
  server_now: string; room: Room; categories: Category[]; rounds: Round[]; answers: SavedAnswers[];
  results?: AnswerResult[]; validation?: ValidationProgress; standings?: Standing[];
  viewer_id?: string; manual_reviews?: ManualReviewPlayer[];
};
export type SaveResult = { ok: boolean; revision?: number; answers?: Answers; error?: "ROUND_CLOSED" | "REVISION_CONFLICT" };
export type ServerClock = { serverTime: number; receivedAt: number };
export function remainingSeconds(deadline: string | null, clock: ServerClock, monotonicNow: number): number {
  if (!deadline) return 0;
  return Math.max(0, Math.ceil((Date.parse(deadline) - clock.serverTime - (monotonicNow - clock.receivedAt)) / 1000));
}
export function answersFilled(categories: Pick<Category, "id">[], answers: Answers): boolean {
  return categories.length > 0 && categories.every(category => !!answers[category.id]?.trim());
}
export function gameError(error: unknown): string {
  const message = error && typeof error === "object" && "message" in error ? String(error.message) : "";
  if (message.includes("MEMBERSHIP_REQUIRED") || message.includes("AUTH_REQUIRED")) return "Гостинската сесија или членството не е достапно. Приклучи се повторно со кодот.";
  if (message.includes("STOP_INCOMPLETE")) return "Пополнете ги сите категории пред да притиснете СТОП!";
  if (message.includes("STOP_NOT_ALLOWED")) return "Во режимот на време нема СТОП.";
  if (message.includes("INVALID_ANSWERS")) return "Секој одговор може да има најмногу 100 знаци.";
  if (message.includes("Could not find the function") || message.includes("NOT_CONFIGURED")) return "Играта сè уште не е достапна. Потребно е ажурирање на серверот.";
  return "Не успеавме да се поврземе. Провери ја врската и обиди се повторно.";
}
