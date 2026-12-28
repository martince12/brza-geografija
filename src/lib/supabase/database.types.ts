import type { Category, LobbySnapshot, Player, Room } from "@/features/lobby/model";
type Table<Row> = { Row: Row; Insert: never; Update: never; Relationships: [] };
type ConfigArgs = { p_rounds: number; p_duration: number; p_mode: string; p_max: number; p_categories: string[] };
export type Database = {
  public: {
    Tables: { rooms: Table<Room>; players: Table<Player>; categories: Table<Category> };
    Views: Record<string, never>;
    Functions: {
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
