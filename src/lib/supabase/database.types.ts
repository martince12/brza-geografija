import type { GameSnapshot, Round, SavedAnswers, SaveResult, Answers } from "@/features/game/model";
import type { Category, LobbySnapshot, Player, Room } from "@/features/lobby/model";
type Table<Row> = { Row: Row; Insert: never; Update: never; Relationships: [] };
type ConfigArgs = { p_rounds: number; p_duration: number; p_mode: string; p_max: number; p_categories: string[] };
export type Database = {
  public: {
    Tables: { rooms: Table<Room>; players: Table<Player>; categories: Table<Category>; rounds: Table<Round>; round_answers: Table<SavedAnswers> };
    Views: Record<string, never>;
    Functions: {
      set_ready: { Args: { p_room_id: string; p_ready: boolean }; Returns: undefined };
      get_game: { Args: { p_code: string }; Returns: GameSnapshot };
      get_match: { Args: { p_code: string; p_match: string }; Returns: GameSnapshot };
      play_again: { Args: { p_room: string; p_match: string }; Returns: string };
      set_manual_score: { Args: { p_round: string; p_user: string; p_category: string; p_points: number; p_revision: number }; Returns: number };
      confirm_manual_scores: { Args: { p_round: string; p_revision: number }; Returns: boolean };
      resolve_absent_reviewer: { Args: { p_round: string; p_user: string; p_revision: number }; Returns: boolean };
      take_over_review_host: { Args: { p_round: string }; Returns: undefined };
      set_validation_mode: { Args: { p_room: string; p_mode: 'manual' }; Returns: undefined };
      list_completed_games: { Args: Record<string, never>; Returns: { code: string; match_id: string; created_at: string; rounds_count: number; validated_rounds: number }[] };
      save_answers: { Args: { p_round_id: string; p_expected_revision: number; p_answers: Answers; p_stop?: boolean }; Returns: SaveResult };
      create_room: { Args: ConfigArgs & { p_request_id: string; p_nickname: string }; Returns: string };
      join_room: { Args: { p_code: string; p_nickname: string }; Returns: string };
      update_room: { Args: ConfigArgs & { p_room_id: string }; Returns: undefined };
      leave_room: { Args: { p_room_id: string }; Returns: undefined };
      get_lobby: { Args: { p_code: string }; Returns: LobbySnapshot | null };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
