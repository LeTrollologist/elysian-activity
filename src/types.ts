export interface UserProfile {
  id: string;
  username: string;
  display_name: string;
  timezone?: string;
  timezone_label?: string | null;
  discord_user_id?: string | null;
  preferences?: Record<string, unknown>;
}

export interface SessionResponse {
  activity_token: string;
  discord_access_token: string;
  expires_in: number;
  profile: UserProfile;
}

export interface RuntimeConfig {
  apiBase: string;
  updatedAt?: string | null;
}

export interface Point {
  x: number;
  y: number;
}

export type ElementKind = "stroke" | "text" | "rect" | "ellipse" | "line";
export type Tool = "pen" | "line" | "rect" | "ellipse" | "text" | "eraser";

export type ElementData = Record<string, unknown>;

export interface BoardElement {
  id: string;
  kind: ElementKind;
  data: ElementData;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  element_count: number;
}

export interface Board {
  id: string;
  name: string;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  elements: BoardElement[];
}

export interface Participant {
  id: string;
  username: string;
  global_name?: string | null;
  nickname?: string;
  avatar?: string | null;
  bot?: boolean;
}

export type ServerEvent =
  | { type: "snapshot"; elements: BoardElement[] }
  | { type: "upsert"; element: BoardElement }
  | { type: "delete"; ids: string[] }
  | { type: "board_deleted" }
  | { type: "error"; message: string };

export interface ActivityConnection {
  apiBase: string;
  session: SessionResponse;
  profile: UserProfile;
  sdk: import("@discord/embedded-app-sdk").DiscordSDK;
}
