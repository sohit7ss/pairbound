import { useEffect, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { Scene } from "./components/Scene";
import { useStore } from "./game/store";
import { createRoom, joinRoom, tryReconnect, sendChat, sendEmote, leaveRoom, inputState, SERVER_CONFIG_ERROR } from "./game/net";
import { subscribeVoice, joinVoice, leaveVoice, toggleMute, tapToHear, type VoiceState } from "./game/voice";

export default function App() {
  const s = useStore();
  // "Arrived through an invite URL" is separate from "currently editing a code".
  const inviteCode = new URLSearchParams(location.search).get("room")?.toUpperCase() ?? "";
  const [name, setName] = useState(localStorage.getItem("pairbound-name") ?? "");
  const [manualCode, setManualCode] = useState("");
  const [inviteDismissed, setInviteDismissed] = useState(false);
  const showInvite = Boolean(inviteCode) && !inviteDismissed;
  const [chatText, setChatText] = useState("");
  const [chatOpen, setChatOpen] = useState(true);
  const chatEnd = useRef<HTMLDivElement>(null);

  useEffect(() => { void tryReconnect(inviteCode); }, []); // eslint-disable-line
  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: "smooth" }); }, [s.chat.length]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return; // chat releases gameplay input
      const k = e.key.toLowerCase();
      if (k === " ") { inputState.jumpQueued = true; e.preventDefault(); }
      if (k === "f") sendEmote("wave");
      inputState.keys.add(k === "shift" ? "shift" : k);
    };
    const up = (e: KeyboardEvent) => inputState.keys.delete(e.key.toLowerCase());
    const blur = () => inputState.keys.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); };
  }, []);

  const saveName = () => localStorage.setItem("pairbound-name", name.trim());
  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); s.set({ copied: label }); }
    catch { s.set({ copied: "Copy failed — select it manually" }); }
    setTimeout(() => s.set({ copied: "" }), 2200);
  };

  if (s.phase !== "playing") {
    return (
      <div className="landing">
        <div className="card">
          <div className="logo">🏝️💗</div>
          <h1>Pairbound Isle</h1>
          <p className="tag">A tiny floating island for you two. Send a link, meet on Arrival Beach, talk, explore, wave.</p>
          {showInvite && <p className="invite">You were invited to island <b>{inviteCode}</b> — just add your name.</p>}
          <label>Your display name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sohit" maxLength={20} autoFocus
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                saveName();
                if (showInvite) void joinRoom(name, inviteCode);
                else if (manualCode.trim()) void joinRoom(name, manualCode);
              }} />
          </label>
          {showInvite ? (
            <>
              <button className="primary" disabled={s.phase === "connecting"} onClick={() => { saveName(); void joinRoom(name, inviteCode); }}>
                {s.phase === "connecting" ? "Joining…" : `Join island ${inviteCode}`}
              </button>
              <button className="ghost" onClick={() => setInviteDismissed(true)}>Create my own island instead</button>
            </>
          ) : (
            <>
              <button className="primary" disabled={s.phase === "connecting"} onClick={() => { saveName(); void createRoom(name, "couple"); }}>
                💑 Create couple island (2 players)
              </button>
              <button className="secondary" disabled={s.phase === "connecting"} onClick={() => { saveName(); void createRoom(name, "friends"); }}>
                👯 Create friend island (up to 4)
              </button>
              <form className="joinrow" onSubmit={(e) => { e.preventDefault(); if (manualCode.trim()) { saveName(); void joinRoom(name, manualCode); } }}>
                <input aria-label="Room code" value={manualCode}
                  onChange={(e) => setManualCode(e.target.value.toUpperCase())}
                  placeholder="Room code e.g. LOVE-4821" autoComplete="off" spellCheck={false} />
                <button type="submit" disabled={!manualCode.trim() || s.phase === "connecting"}>
                  {s.phase === "connecting" ? "Joining…" : "Join"}
                </button>
              </form>
            </>
          )}
          {SERVER_CONFIG_ERROR && <p className="error" role="alert">{SERVER_CONFIG_ERROR}</p>}
          {s.error && <p className="error" role="alert">{s.error}</p>}
          <p className="hint">No account, no download. Works with keyboard alone (WASD + arrow keys), trackpad, or touch.</p>
        </div>
      </div>
    );
  }

  const inviteLink = `${location.origin}${location.pathname}?room=${s.code}`;
  return (
    <div className="game" onPointerDown={(e) => {
      // drag on empty canvas area rotates camera (touch + mouse)
      if ((e.target as HTMLElement).tagName !== "CANVAS") return;
      let lx = e.clientX, ly = e.clientY;
      const move = (ev: PointerEvent) => {
        inputState.cameraYaw -= (ev.clientX - lx) * 0.005;
        inputState.cameraPitch = Math.min(1.1, Math.max(0.12, inputState.cameraPitch + (ev.clientY - ly) * 0.004));
        lx = ev.clientX; ly = ev.clientY;
      };
      const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
      window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    }}>
      <Canvas shadows={localStorage.getItem("pairbound-quality") !== "low"} dpr={localStorage.getItem("pairbound-quality") === "low" ? [1, 1] : [1, 1.5]} camera={{ fov: 55, near: 0.1, far: 220, position: [0, 8, 30] }}>
        <Scene />
      </Canvas>

      <div className="hud top-left">
        <b>🏝️ {s.code}</b>
        <span>{s.players.filter((p) => p.connected).length}/{s.capacity} here · {s.mode === "couple" ? "Couple" : "Friends"}</span>
        <div className="row">
          <button onClick={() => void copy(inviteLink, "Invite link copied!")}>Copy invite link</button>
          <button onClick={() => void copy(s.code, "Room code copied!")}>Copy code</button>
          <button onClick={() => void leaveRoom()}>Leave</button>
        </div>
        {s.copied && <span className="copied">✓ {s.copied}</span>}
        <div className="players">
          {s.players.map((p) => <span key={p.id} style={{ color: p.color }}>● {p.name}{p.isLocal ? " (you)" : ""}{p.connected ? "" : " — away, seat held"}</span>)}
        </div>
      </div>

      <div className="hud controls-hint">WASD move · Shift run · Space jump · ←→↑↓ camera · F wave · drag to look</div>
      {s.notice && <div className="hud notice">{s.notice}</div>}

      <VoicePanel mode={s.mode} />

      <div className="hud emotes">
        {(["wave", "dance", "hug", "sit"] as const).map((e) => (
          <button key={e} onClick={() => sendEmote(e)}>{e === "wave" ? "👋" : e === "dance" ? "💃" : e === "hug" ? "🤗" : "🧘"} {e}</button>
        ))}
      </div>

      <Joystick />
      <div className="touch-actions">
        <button onPointerDown={() => { inputState.jumpQueued = true; }}>Jump</button>
        <button onPointerDown={() => { inputState.touchRun = true; }} onPointerUp={() => { inputState.touchRun = false; }}>Run</button>
      </div>

      <div className={`hud chat ${chatOpen ? "" : "closed"}`}>
        <button className="chat-toggle" onClick={() => setChatOpen(!chatOpen)}>💬 Chat</button>
        {chatOpen && (
          <>
            <div className="chat-log">
              {s.chat.map((m, i) => <div key={i}><b style={{ color: m.color }}>{m.from}:</b> {m.text}</div>)}
              <div ref={chatEnd} />
            </div>
            <form onSubmit={(e) => { e.preventDefault(); if (chatText.trim()) sendChat(chatText.trim()); setChatText(""); }}>
              <input value={chatText} onChange={(e) => setChatText(e.target.value)} placeholder="Say something…" maxLength={240}
                onFocus={() => { inputState.chatFocused = true; inputState.keys.clear(); }}
                onBlur={() => { inputState.chatFocused = false; }} />
              <button type="submit">Send</button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function Joystick() {
  const ref = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const handle = (e: React.PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const len = Math.hypot(dx, dy) || 1;
    const cl = Math.min(len, 38);
    const nx = (dx / len) * (cl / 38), ny = (dy / len) * (cl / 38);
    setKnob({ x: nx * 38, y: ny * 38 });
    inputState.touchX = nx; inputState.touchZ = ny;
  };
  const end = () => { setKnob({ x: 0, y: 0 }); inputState.touchX = 0; inputState.touchZ = 0; };
  return (
    <div ref={ref} className="joystick" onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); handle(e); }}
      onPointerMove={(e) => { if (e.buttons) handle(e); }} onPointerUp={end} onPointerCancel={end}>
      <div className="knob" style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }} />
    </div>
  );
}

function VoicePanel({ mode }: { mode: string }) {
  const [v, setV] = useState<VoiceState | null>(null);
  useEffect(() => subscribeVoice(setV), []);
  if (!v) return null;
  if (mode !== "couple") {
    return <div className="hud voice"><span>🎙️ Private voice is for couple islands — friend islands are text-only.</span></div>;
  }
  return (
    <div className="hud voice" aria-live="polite">
      <b>🎙️ Private voice for this island</b>
      {v.status === "idle" || v.status === "error" ? (
        <button className="voice-join" onClick={() => void joinVoice()}>Join private voice</button>
      ) : v.status === "connecting" ? (
        <span>Connecting voice…</span>
      ) : (
        <>
          <span>{v.partnerInCall ? "Partner is in the call" : "Waiting for your partner to join voice"}</span>
          <span className="speaking">
            {v.speaking.length ? `Speaking: ${v.speaking.join(", ")}` : "No one speaking"}
            {v.muted ? " · you are muted" : ""}
          </span>
          <div className="row">
            <button onClick={() => void toggleMute()}>{v.muted ? "Unmute" : "Mute"}</button>
            <button onClick={() => leaveVoice()}>Leave voice</button>
          </div>
          {v.needsTapToHear && <button onClick={() => void tapToHear()}>Tap to hear your partner</button>}
        </>
      )}
      {v.error && <span className="voice-error" role="alert">{v.error}</span>}
    </div>
  );
}
