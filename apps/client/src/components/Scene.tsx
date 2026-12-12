import { useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { Island } from "./Island";
import { inputState, localBody, renderPlayers } from "../game/net";
import { useStore } from "../game/store";

function Avatar({ id, isLocal }: { id: string; isLocal: boolean }) {
  const group = useRef<THREE.Group>(null!);
  const armR = useRef<THREE.Group>(null!);
  const armL = useRef<THREE.Group>(null!);
  const body = useRef<THREE.Group>(null!);
  const meta = useStore((s) => s.players.find((p) => p.id === id));
  useFrame((state, dt) => {
    const rp = renderPlayers.get(id);
    if (!rp || !group.current) return;
    if (isLocal) { rp.x = localBody.x; rp.y = localBody.y; rp.z = localBody.z; rp.yaw = localBody.yaw; }
    else {
      const a = 1 - Math.exp(-12 * dt); // remote interpolation smoothing
      rp.x += (rp.tx - rp.x) * a; rp.y += (rp.ty - rp.y) * a; rp.z += (rp.tz - rp.z) * a;
      let dy = rp.tyaw - rp.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      rp.yaw += dy * a;
    }
    const t = state.clock.elapsedTime;
    const emoteAge = (Date.now() - rp.emoteAt) / 1000;
    const waving = rp.emote === "wave" && emoteAge < 2.2;
    const dancing = rp.emote === "dance" && emoteAge < 3;
    const sitting = rp.emote === "sit" && emoteAge < 6;
    const hugging = rp.emote === "hug" && emoteAge < 2.4; // solo hug: arms open wide, then squeeze in
    const hugPhase = hugging ? Math.sin(Math.min(emoteAge / 2.4, 1) * Math.PI) : 0;
    group.current.position.set(rp.x, rp.y + (dancing ? Math.abs(Math.sin(t * 8)) * 0.22 : 0), rp.z);
    group.current.rotation.y = rp.yaw;
    body.current.position.y = sitting ? -0.55 : 0;
    body.current.rotation.z = dancing ? Math.sin(t * 8) * 0.18 : 0;
    body.current.rotation.x = hugging ? hugPhase * 0.22 : 0; // lean into the hug
    const holding = !!rp.holding; // hand-holding: both arms reach out sideways, gentle sway
    armR.current.rotation.z = waving ? -2.4 + Math.sin(t * 10) * 0.45 : dancing ? -2.6 : hugging ? -1.5 * hugPhase : holding ? -1.15 + Math.sin(t * 3) * 0.08 : 0.15;
    armL.current.rotation.z = dancing ? 2.6 : hugging ? 1.5 * hugPhase : holding ? 1.15 - Math.sin(t * 3) * 0.08 : -0.15;
    armR.current.rotation.x = hugging ? -1.25 * hugPhase : 0; // arms reach forward
    armL.current.rotation.x = hugging ? -1.25 * hugPhase : 0;
  });
  if (!meta) return null;
  return (
    <group ref={group}>
      <group ref={body}>
        <mesh position={[0, 0.75, 0]} castShadow><capsuleGeometry args={[0.34, 0.62, 6, 12]} /><meshStandardMaterial color={meta.color} flatShading transparent={!meta.connected} opacity={meta.connected ? 1 : 0.45} /></mesh>
        <mesh position={[0, 1.62, 0]} castShadow><sphereGeometry args={[0.34, 16, 16]} /><meshStandardMaterial color="#ffd9b8" flatShading /></mesh>
        <mesh position={[0, 1.82, -0.04]}><sphereGeometry args={[0.35, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2]} /><meshStandardMaterial color="#4a3226" flatShading /></mesh>
        <mesh position={[-0.12, 1.66, 0.3]}><sphereGeometry args={[0.045, 8, 8]} /><meshStandardMaterial color="#26221f" /></mesh>
        <mesh position={[0.12, 1.66, 0.3]}><sphereGeometry args={[0.045, 8, 8]} /><meshStandardMaterial color="#26221f" /></mesh>
        <group ref={armL} position={[-0.42, 1.18, 0]}><mesh position={[0, -0.3, 0]} castShadow><capsuleGeometry args={[0.11, 0.42, 4, 8]} /><meshStandardMaterial color={meta.color} flatShading /></mesh></group>
        <group ref={armR} position={[0.42, 1.18, 0]}><mesh position={[0, -0.3, 0]} castShadow><capsuleGeometry args={[0.11, 0.42, 4, 8]} /><meshStandardMaterial color={meta.color} flatShading /></mesh></group>
      </group>
      <Nameplate text={meta.connected ? meta.name : `${meta.name} (away)`} />
    </group>
  );
}

function CameraRig() {
  const { camera } = useThree();
  const look = useRef(new THREE.Vector3());
  useFrame((_, dt) => {
    const dist = 10.5;
    const yaw = inputState.cameraYaw, pitch = inputState.cameraPitch;
    const target = new THREE.Vector3(
      localBody.x + Math.sin(yaw) * Math.cos(pitch) * dist,
      localBody.y + Math.sin(pitch) * dist + 1.6,
      localBody.z + Math.cos(yaw) * Math.cos(pitch) * dist,
    );
    camera.position.lerp(target, 1 - Math.exp(-8 * dt));
    look.current.lerp(new THREE.Vector3(localBody.x, localBody.y + 1.4, localBody.z), 1 - Math.exp(-14 * dt));
    camera.lookAt(look.current);
  });
  return null;
}

export function Scene() {
  const players = useStore((s) => s.players);
  return (
    <>
      <color attach="background" args={["#aee3f5"]} />
      <fog attach="fog" args={["#cdeefb", 55, 130]} />
      <hemisphereLight args={["#fff4e0", "#6fae7a", 0.95]} />
      <directionalLight position={[18, 26, 12]} intensity={1.9} castShadow shadow-mapSize={[1024, 1024]} shadow-camera-left={-32} shadow-camera-right={32} shadow-camera-top={32} shadow-camera-bottom={-32} />
      <Island />
      {players.map((p) => <Avatar key={p.id} id={p.id} isLocal={p.isLocal} />)}
      <CameraRig />
    </>
  );
}

function Nameplate({ text }: { text: string }) {
  const texture = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 512; canvas.height = 128;
    const ctx = canvas.getContext("2d")!;
    ctx.font = "bold 52px system-ui, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.lineWidth = 10; ctx.strokeStyle = "rgba(51,48,46,0.9)";
    ctx.strokeText(text, 256, 64);
    ctx.fillStyle = "#ffffff"; ctx.fillText(text, 256, 64);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, [text]);
  return (
    <sprite position={[0, 2.35, 0]} scale={[2.2, 0.55, 1]}>
      <spriteMaterial map={texture} transparent depthWrite={false} />
    </sprite>
  );
}
