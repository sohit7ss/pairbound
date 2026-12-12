import { randomUUID } from "node:crypto";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";

export interface VoiceGrant {
  url: string;
  token: string;
  identity: string;
  voiceRoom: string;
}

export interface VoiceService {
  readonly enabled: boolean;
  issue(input: { voiceRoom: string; seat: number }): Promise<VoiceGrant>;
  remove(voiceRoom: string, identity: string): Promise<void>;
}

export interface VoiceEnv {
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
}

/**
 * LiveKit token issuance + participant removal.
 * Tokens are short-lived (10 min), scoped to one opaque voice room, and grant
 * microphone publication + audio subscription only: no camera, screen share,
 * data publication, metadata updates, or any administrative grant. Recording
 * is never enabled (no roomRecord grant, no egress is ever started).
 * Removal via RoomServiceClient terminates an active call immediately; we do
 * not rely on token expiry, and we stop issuing new tokens once game-session
 * authorization ends, so a removed participant cannot rejoin.
 */
export function createVoiceService(env: VoiceEnv = process.env as VoiceEnv): VoiceService {
  const url = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  const enabled = Boolean(url && apiKey && apiSecret);
  let roomService: RoomServiceClient | null = null;

  return {
    enabled,
    async issue({ voiceRoom, seat }) {
      if (!enabled) throw new Error("voice-unavailable");
      // Server-assigned opaque identity, unique per issuance so removal of a
      // stale credential never touches a later legitimate session.
      const identity = `seat${seat}-${randomUUID()}`;
      const at = new AccessToken(apiKey!, apiSecret!, { identity, ttl: "10m" });
      at.addGrant({
        roomJoin: true,
        room: voiceRoom,
        canPublish: true,
        canPublishSources: [TrackSource.MICROPHONE],
        canSubscribe: true,
        canPublishData: false,
        canUpdateOwnMetadata: false,
        roomCreate: false,
        roomList: false,
        roomRecord: false,
        roomAdmin: false,
        ingressAdmin: false,
        hidden: false,
      });
      return { url: url!, token: await at.toJwt(), identity, voiceRoom };
    },
    async remove(voiceRoom, identity) {
      if (!enabled) return;
      roomService ??= new RoomServiceClient(
        url!.replace(/^wss:/, "https:").replace(/^ws:/, "http:"),
        apiKey!,
        apiSecret!,
      );
      try {
        await roomService.removeParticipant(voiceRoom, identity);
      } catch {
        // Participant may never have connected or already left; removal is
        // best-effort and must not block game-session teardown.
      }
    },
  };
}

let current: VoiceService = createVoiceService();
export function voiceService(): VoiceService {
  return current;
}
/** Test seam: swap in a fake (or local-LiveKit-backed) service. */
export function setVoiceServiceForTests(service: VoiceService | null): void {
  current = service ?? createVoiceService();
}
