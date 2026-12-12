import { onGameLeave, requestVoiceToken, sendVoiceLeave } from "./net";

/**
 * Private voice for this island (LiveKit). This module is lazy-loaded only
 * when the player taps "Join private voice", so exploring players never
 * download livekit-client. Microphone access is requested only inside
 * joinVoice(), i.e. after that explicit tap.
 */
export type VoiceStatus = "idle" | "connecting" | "connected" | "error";
export interface VoiceState {
  status: VoiceStatus;
  muted: boolean;
  error: string;
  speaking: string[]; // display labels: "You" / "Partner"
  partnerInCall: boolean;
  needsTapToHear: boolean;
  remoteLevel: number; // 0..1, for speaking indicator + automated audio checks
  connection: string; // LiveKit connection state, e.g. "connected"
  transport: string; // selected ICE transport, e.g. "udp", "tcp", "relay/udp" ("" if unknown)
}
const initial: VoiceState = {
  status: "idle", muted: false, error: "", speaking: [],
  partnerInCall: false, needsTapToHear: false, remoteLevel: 0,
  connection: "disconnected", transport: "",
};
let state: VoiceState = { ...initial };
const listeners = new Set<(s: VoiceState) => void>();
function emit(patch: Partial<VoiceState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
}
export function subscribeVoice(fn: (s: VoiceState) => void): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}
export function voiceState(): VoiceState { return state; }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let lkRoom: any = null;
let audioEls: HTMLAudioElement[] = [];
let analyserCleanup: (() => void) | null = null;
let joining = false;

function cleanupMedia() {
  analyserCleanup?.(); analyserCleanup = null;
  for (const el of audioEls) { el.pause(); el.srcObject = null; el.remove(); }
  audioEls = [];
  if (lkRoom) {
    try {
      for (const pub of lkRoom.localParticipant.trackPublications.values()) {
        pub.track?.stop();
      }
    } catch { /* already gone */ }
    void lkRoom.disconnect().catch(() => undefined);
    lkRoom = null;
  }
}

export async function joinVoice(): Promise<void> {
  if (joining || state.status === "connected") return;
  joining = true;
  emit({ status: "connecting", error: "", muted: false });
  try {
    const [{ Room, RoomEvent, Track }, grant] = await Promise.all([
      import("livekit-client"), // lazy chunk, fetched only on explicit tap
      requestVoiceToken(),
    ]);
    const room = new Room({ adaptiveStream: false, dynacast: false });
    lkRoom = room;

    room.on(RoomEvent.TrackSubscribed, (track: any, _pub: any, participant: any) => {
      if (track.kind !== Track.Kind.Audio) return;
      const el = track.attach() as HTMLAudioElement;
      el.autoplay = true;
      el.dataset.pairboundVoice = "remote";
      document.body.appendChild(el);
      audioEls.push(el);
      void el.play().catch(() => emit({ needsTapToHear: true }));
      startLevelMeter(track);
      emit({ partnerInCall: true });
      void participant;
    });
    room.on(RoomEvent.TrackUnsubscribed, (track: any) => {
      for (const el of track.detach()) { el.remove(); audioEls = audioEls.filter((a) => a !== el); }
    });
    room.on(RoomEvent.ParticipantConnected, () => emit({ partnerInCall: true }));
    room.on(RoomEvent.ParticipantDisconnected, () => emit({ partnerInCall: false, speaking: state.speaking.filter((x) => x === "You") }));
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: any[]) => {
      emit({
        speaking: speakers.map((p) => (p === room.localParticipant ? "You" : "Partner")),
      });
    });
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      emit({ needsTapToHear: !room.canPlaybackAudio });
    });
    room.on(RoomEvent.ConnectionStateChanged, (connState: string) => emit({ connection: String(connState) }));
    room.on(RoomEvent.Disconnected, () => {
      if (lkRoom === room) { cleanupMedia(); emit({ ...initial }); }
    });

    await room.connect(grant.url, grant.token);
    // Microphone permission is requested here, after the explicit tap.
    await room.localParticipant.setMicrophoneEnabled(true);
    emit({
      status: "connected", connection: String(room.state ?? "connected"),
      partnerInCall: room.remoteParticipants.size > 0,
      needsTapToHear: !room.canPlaybackAudio,
    });
    exposeTestHook();
    void reportTransport(room);
  } catch (e) {
    cleanupMedia();
    const msg = e instanceof Error ? e.message : "Voice could not start.";
    const denied = /permission|denied|notallowed/i.test(msg) || (e as { name?: string })?.name === "NotAllowedError";
    emit({
      ...initial, status: "error",
      error: denied
        ? "Microphone permission was denied. You can keep exploring and chatting — tap Join private voice to try again."
        : msg,
    });
  } finally {
    joining = false;
  }
}

function startLevelMeter(track: any) {
  analyserCleanup?.();
  try {
    const stream: MediaStream | undefined = track.mediaStream;
    if (!stream) return;
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
      if (Math.abs(peak - state.remoteLevel) > 0.02) emit({ remoteLevel: peak });
    }, 200);
    analyserCleanup = () => { window.clearInterval(timer); void ctx.close().catch(() => undefined); };
  } catch { /* level meter is best-effort */ }
}

export async function toggleMute(): Promise<void> {
  if (!lkRoom || state.status !== "connected") return;
  const next = !state.muted;
  try {
    await lkRoom.localParticipant.setMicrophoneEnabled(!next);
    emit({ muted: next });
  } catch {
    emit({ error: "Could not change microphone state." });
  }
}

export function leaveVoice(): void {
  sendVoiceLeave(); // server removes the LiveKit participant promptly
  cleanupMedia();
  emit({ ...initial });
}

export async function tapToHear(): Promise<void> {
  try {
    await lkRoom?.startAudio();
    for (const el of audioEls) await el.play().catch(() => undefined);
    emit({ needsTapToHear: false });
  } catch { /* keep the button visible */ }
}

function exposeTestHook() {
  const w = window as unknown as { __pairbound?: Record<string, unknown> };
  w.__pairbound = { ...(w.__pairbound ?? {}), voiceState: () => ({ ...state }) };
}
exposeTestHook();

// Leaving the island or losing the game connection ends voice immediately;
// rejoining the game never silently reopens the microphone.
onGameLeave(() => {
  if (state.status !== "idle" || lkRoom) { cleanupMedia(); emit({ ...initial }); }
});

/** Report the selected ICE transport (protocol + candidate type) for
 *  diagnostics. Never exposes tokens, credentials, or IP addresses. */
async function reportTransport(room: any): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const pc = room.engine?.pcManager?.publisher?.pc ?? room.engine?.pcManager?.subscriber?.pc;
      const stats: RTCStatsReport | undefined = await pc?.getStats?.();
      if (stats) {
        let found = "";
        stats.forEach((report: any) => {
          if (report.type === "candidate-pair" && (report.nominated || report.state === "succeeded") && report.localCandidateId) {
            const local = stats.get(report.localCandidateId);
            if (local) found = `${local.candidateType === "relay" ? "relay/" : ""}${local.protocol ?? ""}`;
          }
        });
        if (found) { emit({ transport: found }); return; }
      }
    } catch { /* stats are best-effort */ }
    await new Promise((r) => setTimeout(r, 1000));
    if (lkRoom !== room) return;
  }
}
