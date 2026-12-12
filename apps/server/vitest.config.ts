import { defineConfig } from "vitest/config";
// Colyseus matchMaker uses process IPC; run tests in a forked single process to avoid pool channel conflicts.
export default defineConfig({ test: { pool: "forks", poolOptions: { forks: { singleFork: true } } } });
