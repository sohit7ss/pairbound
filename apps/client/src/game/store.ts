import { create } from "zustand";
import type { RoomMode } from "@pairbound/shared";
export interface PlayerMeta { id: string; name: string; color: string; seat: number; connected: boolean; isLocal: boolean; }
export interface ChatMsg { from: string; color: string; text: string; at: number; }
interface Store {
  phase: "landing" | "connecting" | "playing";
  error: string; notice: string; copied: string;
  code: string; mode: RoomMode; capacity: number;
  players: PlayerMeta[]; chat: ChatMsg[];
  myId: string; paired: boolean; sync: number; blocked: boolean;
  pairFrom: string; followFrom: string; followLeader: string; followFollower: string;
  set: (p: Partial<Store>) => void;
  pushChat: (m: ChatMsg) => void;
}
export const useStore = create<Store>((set) => ({
  phase: "landing", error: "", notice: "", copied: "", code: "", mode: "couple", capacity: 2,
  players: [], chat: [],
  myId: "", paired: false, sync: 0, blocked: false,
  pairFrom: "", followFrom: "", followLeader: "", followFollower: "",
  set: (p) => set(p),
  pushChat: (m) => set((s) => ({ chat: [...s.chat.slice(-49), m] })),
}));
