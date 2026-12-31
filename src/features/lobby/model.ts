export type GameConfig = { rounds: number; duration: number; mode: "stop" | "timed"; maxPlayers: number; categories: string[] };
export type Room = { id: string; match_id?: string; code: string; host_id: string | null; status: "waiting" | "playing" | "completed" | "closed"; validation_mode?: "manual" | "ai"; game_phase: "waiting" | "roulette" | "active" | "intermission" | "review" | "completed"; current_round: number; next_transition_at: string | null; rounds_count: number; round_duration: number; game_mode: "stop" | "timed"; max_players: number; created_at: string; updated_at: string };
export type Player = { id: string; room_id: string; user_id: string; nickname: string; is_ready: boolean; joined_at: string };
export type Category = { id: string; room_id: string; name: string; display_order: number; created_at: string };
export type LobbySnapshot = { room: Room; players: Player[]; categories: Category[] };
export const DEFAULT_CATEGORIES = ["Држава", "Град", "Планина", "Река", "Животно", "Растение", "Лично име", "Предмет"];
export const DEFAULT_CONFIG: GameConfig = { rounds: 5, duration: 60, mode: "stop", maxPlayers: 8, categories: DEFAULT_CATEGORIES };
export const normalizeCode = (value: string) => value.trim().toUpperCase();
export const validCode = (value: string) => /^[A-Z0-9]{6}$/.test(normalizeCode(value));
export function validateCategory(value: string) {
  return value.length >= 2 && value.length <= 24 && /^[\p{L}\p{N} -]+$/u.test(value) && value === value.trim();
}
export function validateConfig(config: GameConfig): string | null {
  if (![3,5,10,15].includes(config.rounds) || ![30,60,90,120].includes(config.duration) || !["stop","timed"].includes(config.mode)) return "Избери валидни поставки за играта.";
  if (!Number.isInteger(config.maxPlayers) || config.maxPlayers < 2 || config.maxPlayers > 12) return "Избери меѓу 2 и 12 играчи.";
  if (!config.categories.length || config.categories.length > 12) return "Избери од 1 до 12 категории.";
  if (config.categories.some(name => !validateCategory(name))) return "Категориите треба да имаат 2–24 знаци: букви, бројки, празно место или цртичка.";
  if (new Set(config.categories.map(name => name.toLowerCase())).size !== config.categories.length) return "Категориите не смеат да се повторуваат.";
  return null;
}
export function configFromSnapshot(data: LobbySnapshot): GameConfig {
  return { rounds: data.room.rounds_count, duration: data.room.round_duration, mode: data.room.game_mode, maxPlayers: data.room.max_players, categories: data.categories.map(c => c.name) };
}
export function configArgs(config: GameConfig) {
  return { p_rounds: config.rounds, p_duration: config.duration, p_mode: config.mode, p_max: config.maxPlayers, p_categories: config.categories };
}
const messages: Record<string, string> = {
  NOT_CONFIGURED: "Поврзувањето со играта сè уште не е поставено. Обиди се повторно подоцна.",
  AUTH_REQUIRED: "Гостинската сесија не е достапна. Освежи ја страницата и обиди се повторно.",
  INVALID_CODE: "Внеси код од точно 6 латинични букви или бројки.",
  ROOM_NOT_FOUND: "Собата не е пронајдена или е затворена. Провери го кодот.",
  ROOM_FULL: "Собата е полна. Побарај од домаќинот да го зголеми бројот на играчи.",
  GAME_STARTED: "Играта веќе започна. Во моментов не можеш да се приклучиш или да ги менуваш поставките.",
  NICKNAME_TAKEN: "Овој прекар веќе се користи во собата. Избери друг.",
  INVALID_NICKNAME: "Внеси валиден прекар со 2–20 знаци.",
  INVALID_CONFIG: "Провери ги поставките и избраните категории.",
  HOST_ONLY: "Само домаќинот може да ги менува поставките.",
  CAPACITY_TOO_SMALL: "Капацитетот не може да биде помал од бројот на играчи во собата.",
  MEMBERSHIP_REQUIRED: "Немаш членство во оваа соба. Приклучи се со кодот за да продолжиш.",
  PLAY_AGAIN_REQUIRED: "Отвори ги завршените резултати и избери Играј повторно.",
  MATCH_CHANGED: "Оваа игра веќе има понова игра. Отвори ги најновите резултати или тековната соба.",
  REQUEST_CONFLICT: "Ова барање веќе е обработено. Врати се на почетна и обиди се повторно.",
};
export function lobbyError(error: unknown): string {
  const message = error && typeof error === "object" && "message" in error ? String(error.message) : "";
  const match = Object.keys(messages).find(key => message.includes(key));
  return match ? messages[match] : "Не успеавме да се поврземе. Провери ја врската и обиди се повторно.";
}
