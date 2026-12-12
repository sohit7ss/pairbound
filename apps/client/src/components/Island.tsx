import { useMemo } from "react";

function Tree({ x, z, pink = false, s = 1 }: { x: number; z: number; pink?: boolean; s?: number }) {
  return (
    <group position={[x, 0, z]} scale={s}>
      <mesh position={[0, 1, 0]} castShadow><cylinderGeometry args={[0.22, 0.32, 2, 7]} /><meshStandardMaterial color="#7a4a2b" flatShading /></mesh>
      <mesh position={[0, 2.8, 0]} castShadow><icosahedronGeometry args={[1.35, 0]} /><meshStandardMaterial color={pink ? "#ffb7d5" : "#4fae62"} flatShading /></mesh>
      <mesh position={[0.8, 2.2, 0.3]} castShadow><icosahedronGeometry args={[0.85, 0]} /><meshStandardMaterial color={pink ? "#ff9ec7" : "#3d9950"} flatShading /></mesh>
    </group>
  );
}
function Lamp({ x, z }: { x: number; z: number }) {
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 1.1, 0]}><cylinderGeometry args={[0.06, 0.06, 2.2, 6]} /><meshStandardMaterial color="#4a3b31" /></mesh>
      <mesh position={[0, 2.35, 0]}><sphereGeometry args={[0.22, 12, 12]} /><meshStandardMaterial color="#ffd98a" emissive="#ffb84d" emissiveIntensity={0.9} /></mesh>
    </group>
  );
}
function Building({ x, z, color, roof, label }: { x: number; z: number; color: string; roof: string; label: string }) {
  return (
    <group position={[x, 0, z]} rotation={[0, x < 0 ? 0.5 : -0.5, 0]}>
      <mesh position={[0, 1.6, 0]} castShadow receiveShadow><boxGeometry args={[5.4, 3.2, 4.4]} /><meshStandardMaterial color={color} flatShading /></mesh>
      <mesh position={[0, 3.9, 0]} rotation={[0, Math.PI / 4, 0]} castShadow><coneGeometry args={[4.3, 1.8, 4]} /><meshStandardMaterial color={roof} flatShading /></mesh>
      <mesh position={[0, 1.1, 2.23]}><boxGeometry args={[1.1, 2.2, 0.08]} /><meshStandardMaterial color="#5b3a29" /></mesh>
      {[-1.7, 1.7].map((wx) => (
        <mesh key={wx} position={[wx, 1.9, 2.23]}><boxGeometry args={[1.1, 1.1, 0.08]} /><meshStandardMaterial color="#ffe9b0" emissive="#ffca66" emissiveIntensity={0.55} /></mesh>
      ))}
      <mesh position={[0, 3.05, 2.3]}><boxGeometry args={[3.2, 0.55, 0.1]} /><meshStandardMaterial color="#fff6ea" /></mesh>
      <group position={[0, 3.05, 2.37]}>{/* sign board for {label} */}<mesh><planeGeometry args={[0.01, 0.01]} /><meshBasicMaterial transparent opacity={0} /></mesh></group>
    </group>
  );
}

export function Island() {
  const flowers = useMemo(() => {
    const rng = mulberry(42);
    return Array.from({ length: 90 }, () => {
      const a = rng() * Math.PI * 2, r = 4 + rng() * 21;
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, c: ["#ff8fb3", "#ffd166", "#ffffff", "#c39bff"][Math.floor(rng() * 4)] };
    });
  }, []);
  return (
    <group>
      {/* water + floating island body */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -2.4, 0]} receiveShadow>
        <circleGeometry args={[90, 48]} /><meshStandardMaterial color="#57b8d6" transparent opacity={0.92} />
      </mesh>
      <mesh position={[0, -3.7, 0]}><coneGeometry args={[24, 7, 36]} /><meshStandardMaterial color="#8a6a4f" flatShading /></mesh>
      {/* sand rim + grass */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.06, 0]} receiveShadow><circleGeometry args={[29, 48]} /><meshStandardMaterial color="#f2ddae" /></mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow><circleGeometry args={[26.5, 48]} /><meshStandardMaterial color="#79c76f" /></mesh>
      {/* Arrival Beach */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 19]} receiveShadow><circleGeometry args={[6.5, 32]} /><meshStandardMaterial color="#f7e7bd" /></mesh>
      {/* path beach -> plaza */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 8]} receiveShadow><planeGeometry args={[3, 17]} /><meshStandardMaterial color="#e8d3a2" /></mesh>
      {/* Heart Plaza */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, -2]} receiveShadow><circleGeometry args={[6, 40]} /><meshStandardMaterial color="#f3e2c7" /></mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.05, -2]}><ringGeometry args={[5.4, 6, 40]} /><meshStandardMaterial color="#ff8fb3" /></mesh>
      {/* heart tree */}
      <group position={[0, 0, -2]}>
        <mesh position={[0, 1.4, 0]} castShadow><cylinderGeometry args={[0.3, 0.45, 2.8, 8]} /><meshStandardMaterial color="#7a4a2b" flatShading /></mesh>
        <mesh position={[-0.85, 3.9, 0]} castShadow><sphereGeometry args={[1.15, 14, 14]} /><meshStandardMaterial color="#ff7fab" flatShading /></mesh>
        <mesh position={[0.85, 3.9, 0]} castShadow><sphereGeometry args={[1.15, 14, 14]} /><meshStandardMaterial color="#ff7fab" flatShading /></mesh>
        <mesh position={[0, 2.7, 0]} rotation={[Math.PI, 0, 0]} castShadow><coneGeometry args={[1.55, 2.1, 14]} /><meshStandardMaterial color="#ff5c8f" flatShading /></mesh>
      </group>
      <Building x={-11} z={-7} color="#fff1dc" roof="#c96f4a" label="Café" />
      <Building x={11} z={-8} color="#e9e2ff" roof="#7c6bd9" label="Fashion Studio" />
      <Tree x={-14} z={5} pink /><Tree x={-10} z={9} pink s={0.85} /><Tree x={13} z={6} pink />
      <Tree x={16} z={-1} /><Tree x={-17} z={-2} /><Tree x={7} z={-15} /><Tree x={-7} z={-15} pink s={0.9} />
      <Tree x={19} z={11} s={0.8} /><Tree x={-19} z={12} pink s={0.8} /><Tree x={3} z={-20} /><Tree x={-4} z={-19} s={0.85} />
      {/* pier to the south-east */}
      <group position={[14, 0, 17]} rotation={[0, -0.7, 0]}>
        {Array.from({ length: 7 }, (_, i) => (
          <mesh key={i} position={[0, 0.25, i * 1.15]} receiveShadow><boxGeometry args={[2.2, 0.18, 1]} /><meshStandardMaterial color="#a9744f" flatShading /></mesh>
        ))}
      </group>
      {/* home plot marker */}
      <group position={[-15, 0, -13]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]}><planeGeometry args={[7, 6]} /><meshStandardMaterial color="#d9c49a" /></mesh>
        <mesh position={[0, 0.8, -2.4]}><boxGeometry args={[3.4, 1.6, 0.25]} /><meshStandardMaterial color="#fff6ea" flatShading /></mesh>
        <mesh position={[0, 1.95, -2.4]} rotation={[0, 0, 0]}><coneGeometry args={[2.6, 1.1, 4]} /><meshStandardMaterial color="#ff8fb3" flatShading /></mesh>
      </group>
      <Lamp x={-2.4} z={13} /><Lamp x={2.4} z={13} /><Lamp x={-2.4} z={3} /><Lamp x={2.4} z={3} />
      <Lamp x={-5.5} z={-2} /><Lamp x={5.5} z={-2} />
      {flowers.map((f, i) => (
        <mesh key={i} position={[f.x, 0.16, f.z]}><sphereGeometry args={[0.13, 8, 8]} /><meshStandardMaterial color={f.c} /></mesh>
      ))}
      {/* clouds */}
      {[[-22, 15, -28], [20, 18, -20], [0, 20, 30], [-30, 16, 8]].map(([x, y, z], i) => (
        <group key={i} position={[x, y, z]}>
          {[0, 2.2, -2].map((ox, j) => (
            <mesh key={j} position={[ox, j === 1 ? 0.5 : 0, 0]}><sphereGeometry args={[2.2 - j * 0.35, 12, 12]} /><meshStandardMaterial color="#ffffff" transparent opacity={0.9} flatShading /></mesh>
          ))}
        </group>
      ))}
    </group>
  );
}
function mulberry(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
