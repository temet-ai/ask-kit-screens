// The work behind each call, shared by the module (in the ask's REPL) and the detached runner:
// where files go, running the frame checks, a staged still, a clip, and a look by a vision model.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeHypr, realExec, sleep } from "./hypr.mjs";
import { alive, makeHerdr, readJson, withStage, writeJson } from "./stage.mjs";
import { frames, measureClip, record } from "./clip.mjs";

export const KIT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const home = (p) => String(p ?? "").replace(/^~(?=$|\/)/, os.homedir());
export const stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "ask-kit-screens");
export const paths = {
  journal: () => path.join(stateDir(), "stage.json"),
  last: () => path.join(stateDir(), "last-stage.json"),
  job: (id) => path.join(stateDir(), "jobs", `${id}.json`),
  log: () => path.join(stateDir(), "runner.log"),
};
export const logLine = (msg) => {
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.appendFileSync(paths.log(), `${new Date().toISOString()} ${process.pid} ${msg}\n`);
  } catch {}
};

export const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "screen";

/** A new file in the shots folder: <dir>/<date>/<name>-<time>.<ext>, never one that exists. */
export function outFile(settings, name, ext) {
  const dir = path.join(home(settings.SHOTS_DIR || "~/Pictures/screens"), new Date().toISOString().slice(0, 10));
  fs.mkdirSync(dir, { recursive: true });
  const t = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
  for (let n = 1; ; n++) {
    const f = path.join(dir, `${slug(name)}-${t}${n > 1 ? `-${n}` : ""}.${ext}`);
    if (!fs.existsSync(f)) return f;
  }
}

/** Every capture, one JSON line, so a later ask (or the animator kit) can find the frames. */
export function remember(settings, entry) {
  const f = path.join(home(settings.SHOTS_DIR || "~/Pictures/screens"), "index.jsonl");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}

const py = (script, args, timeoutMs = 90_000) => new Promise((resolve, reject) => {
  execFile("python3", ["-I", path.join(KIT_DIR, "lib", script), ...args], { timeout: timeoutMs, maxBuffer: 16 << 20, encoding: "utf8" }, (err, out, errOut) => {
    if (err) reject(new Error(`${script}: ${(errOut || err.message).trim().split("\n").slice(-3).join(" ").slice(0, 400)}`));
    else resolve(out);
  });
});

/** The measured checks on one image (lib/checks.py). */
export async function checkFrame(file, o = {}) {
  return JSON.parse(await py("checks.py", [file, JSON.stringify(o)]));
}

export async function contactSheet(out, items, cols = 3) {
  await py("sheet.py", [out, String(cols), ...items.map((i) => `${i.t}s=${i.file}`)]);
  return out;
}

const deps = () => {
  const h = makeHypr(realExec);
  return { h, exec: realExec, herdr: makeHerdr(realExec), journalPath: paths.journal(), log: logLine };
};

const stageOptions = (p, settings) => ({
  size: p.size,
  window: p.window,
  launch: p.launch,
  herdr: p.herdr,
  zoom: p.zoom,
  holdServices: list(settings.HOLD_SERVICES),
  restoreFiles: list(settings.RESTORE_FILES).map(home),
});
export const list = (v) => (Array.isArray(v) ? v : String(v ?? "").split(/[\s,]+/)).map((s) => String(s).trim()).filter(Boolean);

/** Wait until the window draws the same picture twice in a row (up to about 2 s more), then return whether it did. */
async function settle(stableId, ms) {
  await sleep(ms);
  let last = null;
  for (let i = 0; i < 8; i++) {
    const r = await new Promise((resolve) => execFile("grim", ["-t", "ppm", "-T", String(stableId), "-"], { encoding: "buffer", maxBuffer: 256 << 20 }, (e, out) => resolve(e ? null : out)));
    if (r && last && r.equals(last)) return true;
    last = r;
    await sleep(250);
  }
  return false;
}

/** A still of one window on a stage. */
export async function stagedStill(p, settings) {
  const d = deps();
  const name = p.name || p.window || p.launch;
  const file = p.out ? home(p.out) : outFile(settings, name, "png");
  const { result, restore } = await withStage(stageOptions(p, settings), {
    ...d,
    capture: async (stage) => {
      // The window's own surface (a toplevel capture): no bar, dock, notification or cursor over it.
      const still = await settle(stage.window.stableId, Number(p.settle ?? 1000));
      const g = await realExec("grim", ["-T", String(stage.window.stableId), file], { timeoutMs: 20_000 });
      if (g.code !== 0) throw new Error(`grim -T ${stage.window.stableId}: ${(g.err || g.out).trim().slice(0, 200)}`);
      return { ...stage, settled: still };
    },
  });
  const checks = await checkFrame(file, { size: p.size });
  if (!result.filled) checks.problems.unshift(`the window did not fill the stage: it was ${result.windowSize} on a ${result.size} output`);
  remember(settings, { kind: "still", file, app: result.window.class, size: result.size, staged: true, problems: checks.problems });
  return { file, stage: result, checks: brief(checks), restore };
}

/** A clip of a window on a stage, or of a region already on screen. */
export async function clip(p, settings, region = null, toplevel = null) {
  const seconds = Math.min(60, Math.max(1, Number(p.seconds ?? 8)));
  const fps = Math.min(30, Math.max(2, Number(p.fps ?? 15)));
  const name = p.name || p.window || p.launch || "clip";
  const file = p.out ? home(p.out) : outFile(settings, name, "mp4");
  let rec, restore = null, stage = null;
  if (region || toplevel) {
    rec = await record({ region, toplevel, seconds, fps, file });
  } else {
    const d = deps();
    const out = await withStage(stageOptions(p, settings), {
      ...d,
      capture: async (st) => {
        await settle(st.window.stableId, Number(p.settle ?? 800));
        const during = p.steps?.length ? (start) => runSteps(d.herdr, p.steps, start) : null;
        return { ...st, rec: await record({ toplevel: st.window.stableId, seconds, fps, file, during }) };
      },
    });
    ({ rec, ...stage } = out.result);
    restore = out.restore;
  }
  const info = await measureClip(file);
  if (rec.capturedFps < fps * 0.8) info.problems.push(`frames came at ${rec.capturedFps} per second, below the ${fps} asked for`);
  const dir = file.replace(/\.mp4$/, "-frames");
  const fr = await frames(file, dir, 6, info.duration);
  const sheet = fr.length ? await contactSheet(`${dir}/sheet.png`, fr) : null;
  remember(settings, { kind: "clip", file, sheet, app: stage?.window?.class ?? null, size: `${info.width}x${info.height}`, staged: !(region || toplevel), problems: info.problems });
  return { file, sheet, frames: fr.map((f) => f.file), clip: info, recorded: rec, stage, restore };
}

/** herdr-app commands at given seconds into a clip: [{ at: 2, command: "tab.select", index: 2 }]. */
async function runSteps(herdr, steps, start) {
  for (const s of [...steps].sort((a, b) => a.at - b.at)) {
    const wait = start + Number(s.at) * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    const { at, command, ...args } = s;
    await herdr.do(command, args);
  }
}

/** The model a look runs on: the call's own, else LOOK_MODEL, else haiku. */
export function lookModel(p = {}, settings = {}) {
  const m = String(p.model || settings.LOOK_MODEL || "haiku").trim();
  if (!/^(haiku|sonnet|opus|claude-[a-z0-9.-]+)$/.test(m)) throw new Error(`look's model must be haiku, sonnet, opus or a claude-... model id, not ${m}`);
  return m;
}

/** The claude CLI call for a look: only the Read tool, no MCP servers, no user settings, hooks or
 * CLAUDE.md, a short system prompt and no saved session, so the turn costs the frames and the answer. */
export function lookArgs(prompt, dirs, model) {
  return ["-p", prompt, "--model", model, "--tools", "Read", "--allowedTools", "Read", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--disable-slash-commands", "--no-session-persistence", "--setting-sources", "",
    "--system-prompt", "You look at image files and answer questions about what they show, precisely and briefly.", "--output-format", "json", ...dirs.flatMap((d) => ["--add-dir", d])];
}

/** The taste file's "Visual work" section (to the next heading of the same level), or the whole
 * file when it has no such section. */
export function visualVerdicts(text) {
  const lines = String(text).split("\n");
  const at = lines.findIndex((l) => /^#{1,3}\s+visual work\b/i.test(l));
  if (at < 0) return String(text).trim();
  const level = lines[at].match(/^#+/)[0].length;
  const end = lines.findIndex((l, i) => i > at && new RegExp(`^#{1,${level}}\\s`).test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n").trim();
}

/** A vision model's look at frames, through the claude CLI on the subscription. Only the frames and
 * the question go in; the taste file's Visual work section is added when the call asks for taste. */
export async function look(p, settings) {
  const files = list(p.files ?? p.file).map(home);
  if (!files.length) throw new Error("look needs files: the frames to look at");
  for (const f of files) if (!fs.existsSync(f)) throw new Error(`no file ${f}`);
  const model = lookModel(p, settings);
  const tasteFile = p.taste === true && settings.TASTE_FILE ? home(settings.TASTE_FILE) : null;
  const taste = tasteFile && fs.existsSync(tasteFile) ? tasteFile : null;
  const prompt = [
    p.question || "Describe what each frame shows and anything that looks broken: cut-off text, overlapping parts, empty areas, wrong sizes.",
    "",
    "Frames (read each with the Read tool):",
    ...files.map((f) => `- ${f}`),
    taste ? `\nThe recorded verdicts on visual work, from ${taste}:\n\n${visualVerdicts(fs.readFileSync(taste, "utf8"))}\n\nName each verdict a frame runs into, quoting the line and its date. Say "nothing recorded" when none applies.` : "",
    "\nDescribe only what you can see; say when you cannot tell. Give each finding with the frame it is in and where in the frame. No preamble.",
  ].join("\n");
  const dirs = [...new Set(files.map((f) => path.dirname(f)))];
  const args = lookArgs(prompt, dirs, model);
  const started = Date.now();
  const r = await new Promise((resolve) => {
    const c = spawn("claude", args, { cwd: os.tmpdir(), stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let out = "", err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => c.kill("SIGTERM"), 300_000);
    c.on("close", (code) => (clearTimeout(t), resolve({ code, out, err })));
    c.on("error", (e) => (clearTimeout(t), resolve({ code: 127, out: "", err: e.message })));
  });
  let j = null;
  try {
    j = JSON.parse(r.out);
  } catch {}
  if (r.code !== 0 || !j || j.is_error) throw new Error(`claude -p failed: ${(j?.result || r.err || r.out).trim().slice(0, 300)}`);
  return { files, taste, answer: j.result, model: `${model} (claude CLI)`, seconds: Math.round((Date.now() - started) / 100) / 10, costUsd: j.total_cost_usd ?? null };
}

/** The checks, trimmed for the investigator: problems first, the long lists cut. */
export function brief(c) {
  const out = { width: c.width, height: c.height, problems: c.problems, black: c.black, blank: c.blank, colours: c.colours?.slice(0, 5) };
  if (c.colourBlind?.length) out.colourBlind = c.colourBlind;
  for (const k of ["clippedAtEdge", "cutShort", "lowContrast", "missing", "text"]) if (c[k]) out[k] = c[k].slice(0, k === "text" ? 40 : 10);
  return out;
}

// ---- jobs: a staged capture, a clip or a look runs in a detached runner, so a REPL cell's time
// limit cannot stop it halfway and leave the desktop changed. ----
export function newJob(kind, params, settings) {
  const id = `scr-${Date.now().toString(36)}-${process.pid % 10000}`;
  const job = { id, kind, params, settings, status: "queued", queued: new Date().toISOString() };
  writeJson(paths.job(id), job);
  const child = spawn(process.execPath, [path.join(KIT_DIR, "runner.mjs"), "run", paths.job(id)], { detached: true, stdio: "ignore", env: process.env });
  child.unref();
  return id;
}

export const readJob = (id) => readJson(paths.job(id));

export async function waitJob(id, seconds) {
  const until = Date.now() + Math.min(55, Math.max(0, seconds)) * 1000;
  let j = readJob(id);
  if (!j) throw new Error(`no job ${id}`);
  while (["queued", "running"].includes(j.status) && Date.now() < until) {
    await sleep(400);
    j = readJob(id);
    if (j.status === "running" && j.pid && !alive(j.pid) && readJob(id).status === "running") {
      // The runner died without writing its end; its watchdog (or the next call) restores any stage.
      j = { ...j, status: "failed", error: "the runner stopped before it finished", restore: readJson(paths.last())?.restored ?? null };
      writeJson(paths.job(id), j);
    }
  }
  return j;
}
