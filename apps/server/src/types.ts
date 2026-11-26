import type { AvatarChoice, BotProfile, GameState, ResultsView, RoomMode, RoomStatus, Rules } from '@durak/shared';

export interface Member {
  id: string;
  name: string;
  photoUrl: string | null;
  avatar: AvatarChoice;
  isBot: boolean;
  botProfile: BotProfile | null;
  ready: boolean;
  left: boolean;
  disconnectedAt: number | null;
}

/** Full authoritative room record. Persisted as JSON; NEVER sent to clients as-is. */
export interface RoomData {
  id: string;
  code: string;
  mode: RoomMode;
  status: RoomStatus;
  version: number;
  hostId: string;
  inviteToken: string;
  rules: Rules;
  members: Member[];
  game: GameState | null;
  deadline: number | null;
  results: ResultsView | null;
  gamesPlayed: number;
  durakCount: Record<string, number>;
  recentActions: string[];
  createdAt: number;
  updatedAt: number;
  emptySince: number | null;
}
