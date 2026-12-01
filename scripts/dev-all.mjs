import { spawn } from "node:child_process";

// Starts both FastAPI backend (port 8000) and Vite frontend (port 5173) together
const backend = spawn(
  "python",
  ["-m", "uvicorn", "main:app", "--app-dir", "backend", "--port", "8000"],
  { stdio: "inherit" }
);

const frontend = spawn(
  "node",
  ["./node_modules/vite/bin/vite.js", "--port", "5173"],
  { stdio: "inherit" }
);

function shutdown() {
  try { backend.kill(); } catch {}
  try { frontend.kill(); } catch {}
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
backend.on("exit", (code) => {
  if (code && code !== 0) process.exitCode = code;
});
frontend.on("exit", (code) => {
  if (code && code !== 0) process.exitCode = code;
});
