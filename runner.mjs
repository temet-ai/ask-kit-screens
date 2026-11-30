// Runs one job detached from the ask that queued it: node runner.mjs run <job.json>.
// While a stage is up it also starts a watchdog (node runner.mjs watch <journal> <pid>) that puts
// the desktop back if this process dies without doing it (killed, out of memory, a crash).
import { spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { makeHypr, realExec, sleep } from "./lib/hypr.mjs";
import { alive, makeHerdr, readJson, recover, writeJson } from "./lib/stage.mjs";
import { clip, logLine, look, paths, stagedStill } from "./lib/work.mjs";

const restoreDeps = () => ({ h: makeHypr(realExec), exec: realExec, herdr: makeHerdr(realExec), log: logLine });
const DEADLINE_S = { still: 90, clip: 150, look: 330 };

async function runJob(file) {
  const job = readJson(file);
  const save = (patch) => writeJson(file, Object.assign(job, patch));
  save({ status: "running", pid: process.pid, started: new Date().toISOString() });
  logLine(`job ${job.id} ${job.kind} started`);
  const staged = job.kind === "still" || (job.kind === "clip" && !job.params.region && !job.params.toplevel);
  let finishing = false;
  const abort = async (why) => {
    if (finishing) return;
    finishing = true;
    logLine(`job ${job.id} stopped: ${why}`);
    const restored = staged ? await recover(paths.journal(), { ...restoreDeps(), journalPath: paths.journal() }).catch((e) => ({ ok: false, errors: [e.message] })) : null;
    save({ status: "failed", error: `stopped: ${why}`, restore: restored, finished: new Date().toISOString() });
    process.exit(1);
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => abort(sig));
  setTimeout(() => abort(`ran past ${DEADLINE_S[job.kind]} s`), DEADLINE_S[job.kind] * 1000).unref();
  if (staged) {
    const w = spawn(process.execPath, [fileURLToPath(import.meta.url), "watch", paths.journal(), String(process.pid), String(DEADLINE_S[job.kind] + 30)], { detached: true, stdio: "ignore" });
    w.unref();
  }
  try {
    const result =
      job.kind === "still" ? await stagedStill(job.params, job.settings)
      : job.kind === "clip" ? await clip(job.params, job.settings, job.params.region ?? null, job.params.toplevel ?? null)
      : job.kind === "look" ? await look(job.params, job.settings)
      : (() => { throw new Error(`unknown job kind ${job.kind}`); })();
    finishing = true;
    save({ status: "done", result, finished: new Date().toISOString() });
    logLine(`job ${job.id} done`);
  } catch (e) {
    finishing = true;
    save({ status: "failed", error: e.message, restore: e.restore ?? null, finished: new Date().toISOString() });
    logLine(`job ${job.id} failed: ${e.message}`);
  }
  process.exit(0);
}

// Lives as long as the runner. When the runner is gone and a stage journal is left, it restores it;
// a runner past its deadline is stopped first (its SIGTERM handler restores).
async function watch(journal, pid, maxS) {
  const until = Date.now() + maxS * 1000;
  let stopped = false;
  while (alive(pid)) {
    if (!stopped && Date.now() > until) {
      stopped = true;
      logLine(`watchdog: runner ${pid} ran past its deadline; stopping it`);
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }, 15_000).unref();
    }
    await sleep(500);
  }
  if (!fs.existsSync(journal)) return;
  logLine(`watchdog: runner ${pid} is gone and left a stage; restoring`);
  const r = await recover(journal, { ...restoreDeps(), journalPath: journal }).catch((e) => ({ ok: false, errors: [e.message] }));
  logLine(`watchdog: restore ${r?.ok ? "ok" : JSON.stringify(r)}`);
}

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === "run") await runJob(a);
else if (cmd === "watch") await watch(a, Number(b), Number(c) || 180);
else {
  console.error("usage: node runner.mjs run <job.json> | watch <journal> <pid> [seconds]");
  process.exit(2);
}
