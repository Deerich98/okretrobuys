#!/usr/bin/env node
// Push the OK Retro Buys sweeper snapshot (loop status, LIVE_MODE, log tails) from the Mac that runs
// the loops to admin.okretrobuys.com, where the Sweeper tab shows it. READ-ONLY toward the loops:
// it starts, stops or changes nothing.
//
// Usage (from anywhere):
//   OKRB_ADMIN_PUSH_SECRET=... node push-sweeper-status.mjs [--dry]
// The secret is read from the env, or from HQ .env (OKRB_ADMIN_PUSH_SECRET). Never commit it.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HQ = process.env.HQ_DIR || join(homedir(), "Documents/GitHub/flip-press-hq");
const DIR = join(HQ, "tools/okrb-composer");
const URL_ = process.env.OKRB_ADMIN_URL || "https://admin.okretrobuys.com/api/sweeper-push";
const DRY = process.argv.includes("--dry");

function envSecret() {
  if (process.env.OKRB_ADMIN_PUSH_SECRET) return process.env.OKRB_ADMIN_PUSH_SECRET.trim();
  try {
    const m = readFileSync(join(HQ, ".env"), "utf8").match(/^OKRB_ADMIN_PUSH_SECRET=(.*)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  } catch { return ""; }
}

// Strip anything token-shaped before it leaves the Mac.
const redact = (s) => s
  .replace(/access_token=[^&\s"']+/g, "access_token=[redacted]")
  .replace(/\bEAA[A-Za-z0-9]{20,}/g, "[redacted-meta-token]")
  .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "[redacted-jwt]")
  .replace(/\b(sk|sbp|ghp|gho)_[A-Za-z0-9_-]{10,}/g, "[redacted-key]")
  .replace(/(secret|password|apikey|api_key|authorization)(["'\s:=]+)[^\s"',}]+/gi, "$1$2[redacted]");

function tail(file, lines = 60, maxBytes = 64 * 1024) {
  try {
    const st = statSync(file);
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    const fd = openSync(file, "r");
    readSync(fd, buf, 0, len, st.size - len);
    closeSync(fd);
    const all = buf.toString("utf8").split("\n");
    return { text: redact(all.slice(-lines - 1).join("\n").trim()), mtime: st.mtime.toISOString() };
  } catch { return { text: null, mtime: null }; }
}

function tmuxUp(name) {
  try { execFileSync("tmux", ["has-session", "-t", name], { stdio: "ignore" }); return true; } catch { return false; }
}
function procUp(pattern) {
  try { return execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).trim().length > 0; } catch { return false; }
}

const LOOPS = [
  { name: "okrb-court", what: "ball-in-our-court tracker (~2 min)", script: "run-court-sweep-loop.sh", log: "court.log" },
  { name: "okrb-deal", what: "completed-deal auto-logger (daily 5:25 CT)", script: "run-deal-sweep-loop.sh", log: "deal.log" },
  { name: "okrb-stage", what: "stage-email → targeted deal sweep", script: "run-stage-sweep-listener.sh", log: "stage-sweep.log" },
  { name: "okrb-listener", what: "inbound listener → composer tick", script: "run-listener.sh", log: "listener.log" },
  { name: "okrb-nudge", what: "in-window re-engagement nudges", script: "run-nudge-sweep.sh", log: "sweep.log" },
];

const loops = LOOPS.map((l) => {
  const t = tail(join(DIR, l.log), 1);
  return {
    name: l.name,
    what: l.what,
    running: tmuxUp(l.name) || procUp(`okrb-composer/${l.script}`),
    last_line: t.text ? t.text.split("\n").pop().slice(0, 240) : null,
    log_mtime: t.mtime,
  };
});

const live = {};
try {
  for (const line of readFileSync(join(DIR, "LIVE_MODE"), "utf8").split("\n")) {
    const m = line.match(/^\s*([a-z]+)\s*=\s*(\S+)/);
    if (m) live[m[1]] = /^(true|live|on|1)$/i.test(m[2]);
  }
} catch { /* missing = dark */ }

const logs = {};
for (const f of ["court.log", "deal.log", "stage-sweep.log", "composer.log", "listener.log", "sweep.log", "relaunch.log"]) {
  const t = tail(join(DIR, f), 40);
  if (t.text != null) logs[`${f} (updated ${t.mtime})`] = t.text;
}

const snapshot = { host: "mac", generated_at: new Date().toISOString(), live_mode: live, loops, logs };

if (DRY) {
  console.log(JSON.stringify({ ...snapshot, logs: Object.fromEntries(Object.entries(logs).map(([k, v]) => [k, `${v.length} chars`])) }, null, 2));
  process.exit(0);
}
const secret = envSecret();
if (!secret) { console.error("OKRB_ADMIN_PUSH_SECRET is not set (env or HQ .env)"); process.exit(2); }
const r = await fetch(URL_, {
  method: "POST",
  headers: { "content-type": "application/json", "x-okrb-push-secret": secret },
  body: JSON.stringify(snapshot),
});
console.log(`push ${r.status} ${await r.text()}`);
process.exit(r.ok ? 0 : 1);
