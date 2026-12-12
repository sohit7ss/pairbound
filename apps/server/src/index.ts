import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { Server, matchMaker } from "colyseus";
import { IslandRoom } from "./IslandRoom.js";
import { voiceService } from "./voice.js";

/**
 * Allowed browser origins for HTTP (room-code lookup) and WebSocket entry.
 * Set ALLOWED_ORIGINS on Render to the published Lovable origin, e.g.
 * "https://pairbound-isle.lovable.app". Local development origins are always
 * allowed explicitly. Requests without an Origin header (health checks,
 * server-side tests) are allowed; browsers always send one.
 */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = (env.ALLOWED_ORIGINS ?? "")
    .split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
  return [...new Set([
    "http://localhost:5173", "http://localhost:4173",
    "http://127.0.0.1:5173", "http://127.0.0.1:4173",
    ...configured,
  ])];
}
export function isOriginAllowed(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin) return true;
  return allowedOrigins(env).includes(origin.replace(/\/$/, ""));
}

export async function startServer(port = Number(process.env.PORT ?? 2567)) {
  const app = express();
  app.use(cors({
    origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
  }));
  app.use(express.json());
  app.get("/health", (_req, res) => res.json({
    ok: true, service: "pairbound-isle", voiceConfigured: voiceService().enabled,
    time: new Date().toISOString(),
  }));
  // Resolve a human room code to a Colyseus roomId (codes live in room metadata).
  app.get("/api/rooms/:code", async (req, res) => {
    const code = String(req.params.code).toUpperCase();
    const rooms = await matchMaker.query({ name: "island" });
    const room = rooms.find((r) => (r.metadata as { code?: string } | undefined)?.code === code);
    if (!room) return res.status(404).json({ error: "Room not found. Check the code or ask for a fresh invite link." });
    return res.json({ roomId: room.roomId, code, clients: room.clients, maxClients: room.maxClients, mode: (room.metadata as { mode?: string }).mode });
  });
  const httpServer = createServer(app);
  const gameServer = new Server({
    server: httpServer,
    // WebSocket entry points enforce the same origin allowlist as HTTP.
    verifyClient: (info: { origin?: string }, callback: (ok: boolean, code?: number, message?: string) => void) => {
      const ok = isOriginAllowed(info.origin);
      callback(ok, ok ? undefined : 403, ok ? undefined : "Origin not allowed");
    },
  });
  gameServer.define("island", IslandRoom);
  // Render (and most PaaS) route to $PORT on all interfaces.
  await gameServer.listen(port, "0.0.0.0");
  return { app, httpServer, gameServer, port };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 2567);
  startServer(port).then(() => console.log(`Pairbound Isle server listening on 0.0.0.0:${port}`));
}
