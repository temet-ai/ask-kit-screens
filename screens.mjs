// Screens of running native apps on Hyprland: capturing them, at a set size when asked, and
// checking the frames. The module source: make(ctx) returns the `screens` global.
//
// Reading and acting. A capture of what is already on screen changes nothing and is a read:
// `shot`, `record` of a window or region as it is, `check`, `look`, `windows`, `status`, `recent`.
// Anything that changes the desktop needs `act`: `stage` and a staged `record` (they make a
// headless output, move a window or open a program, pause the services that rewrite monitor
// config, and may set herdr-app's zoom or tab), and `restore`. A stage always puts everything
// back (lib/stage.mjs); a journal left by a runner that died is restored by the next call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeHypr, realExec } from "./lib/hypr.mjs";
import { denied, isTerminal, mask, overlap } from "./lib/guard.mjs";
import { makeHerdr, parseSize, pickWindow, readJson, recover, HERDR_COMMANDS } from "./lib/stage.mjs";
import { brief, checkFrame, contactSheet, list, logLine, lookModel, newJob, outFile, paths, remember, waitJob } from "./lib/work.mjs";
import { frames, measureClip } from "./lib/clip.mjs";

const home = (p) => String(p ?? "").replace(/^~(?=$|\/)/, os.homedir());
const notInThisAsk = (what) => {
  throw new Error(`not in this ask: ${what} changes the desktop, and the caller did not ask for a change (act: true), so nothing was done. Answer what you can, and say that this needs \`ask\` with act: true. Do not look for another way to do it.`);
};
const deny = (why) => {
  throw new Error(`not allowed: ${why}`);
};

export function make({ settings = {}, config, act }) {
  const s = { ...settings };
  // The look step checks frames against the taste kit's file when this kit names none.
  if (!s.TASTE_FILE) s.TASTE_FILE = config?.domains?.taste?.settings?.TASTE_FILE || process.env.TASTE_FILE || "";
  return makeScreens({ settings: s, act: !!act });
}

export function makeScreens({ settings = {}, act = false, exec = realExec } = {}) {
  const h = makeHypr(exec);
  const herdr = makeHerdr(exec);
  const recoverDeps = { h, exec, herdr, log: logLine, journalPath: paths.journal() };

  /** A stage a dead runner left: put it back before anything else, and say so. */
  async function leftover() {
    if (!fs.existsSync(paths.journal())) return null;
    return recover(paths.journal(), recoverDeps);
  }

  const visibleWs = (monitors) => new Set(monitors.filter((m) => !m.disabled).map((m) => m.activeWorkspace?.id));

  function guardWindow(w, o) {
    const why = denied(w);
    if (why) deny(`the window ${w.class} (${w.address}) is refused: ${why}`);
    if (isTerminal(w) && o.terminal !== w.address) deny(`${w.class} (${w.address}) is a terminal, and a terminal may run a coding-agent session. Capture it only when the request names that window, then pass terminal: "${w.address}"`);
  }

  /** A region (layer or "x,y WxH") must not take in a refused window, or a terminal the request did not name. */
  async function guardRegion(region, o) {
    const rect = Array.isArray(region) ? region : /^\s*(-?\d+),(-?\d+)\s+(\d+)x(\d+)\s*$/.exec(String(region))?.slice(1).map(Number);
    if (!rect) throw new Error('region: "x,y WxH" in global layout pixels');
    const [clients, monitors] = await Promise.all([h.clients(), h.monitors()]);
    const shown = visibleWs(monitors);
    for (const c of clients) {
      if (!shown.has(c.workspace?.id) || c.hidden || !overlap(rect, [c.at[0], c.at[1], c.size[0], c.size[1]])) continue;
      const why = denied(c);
      if (why) deny(`the capture would include ${c.class} (${c.address}): ${why}`);
      if (isTerminal(c) && o.terminal !== c.address) deny(`the capture would include the terminal ${c.class} (${c.address}); name that window (terminal: "${c.address}") or pick a region that avoids it`);
    }
    return rect;
  }

  const withRecovered = (r, out) => (r ? { ...out, recovered: r } : out);

  const api = {
    /** Windows open now: class, address, workspace, size, whether a plain shot can see it, and why one is refused. */
    async windows(filter = "") {
      const [clients, monitors] = await Promise.all([h.clients(), h.monitors()]);
      const shown = visibleWs(monitors);
      const q = String(filter).toLowerCase();
      return clients
        .filter((c) => !q || `${c.class} ${c.title}`.toLowerCase().includes(q))
        .map((c) => ({ address: c.address, class: c.class, title: mask(c.title).slice(0, 80), workspace: c.workspace?.name, monitor: monitors.find((m) => m.id === c.monitor)?.name ?? null, at: c.at, size: c.size, floating: !!c.floating, onScreen: shown.has(c.workspace?.id) && !c.hidden, terminal: isTerminal(c), refused: denied(c) }));
    },

    /** A frame of what is on screen now, changing nothing. One of: window (address, class or title), layer (a layer-shell namespace such as a Quickshell panel), region ("x,y WxH"). */
    async shot(o = {}) {
      const rec = await leftover();
      const clients = await h.clients();
      let rect, who, file;
      if (o.window) {
        const w = pickWindow(clients, o.window);
        guardWindow(w, o);
        who = { address: w.address, class: w.class };
        file = o.out ? home(o.out) : outFile(settings, o.name || w.class, "png");
        // A toplevel capture: the window's own surface at its size, on screen or not, nothing over it.
        if (!w.stableId) throw new Error("this Hyprland gives windows no stableId, so a window cannot be captured on its own; use a region");
        const r = await exec("grim", ["-T", String(w.stableId), file], { timeoutMs: 20_000 });
        if (r.code !== 0 || !fs.existsSync(file)) throw new Error(`grim -T ${w.stableId} (${w.class}): ${(r.err || r.out).trim().slice(0, 200)}`);
      } else if (o.layer) {
        const layers = await h.layers();
        const hits = [];
        for (const [mon, v] of Object.entries(layers)) for (const lv of Object.values(v.levels ?? {})) for (const l of lv) if (String(l.namespace).toLowerCase().includes(String(o.layer).toLowerCase())) hits.push({ ...l, mon });
        if (!hits.length) throw new Error(`no layer surface named like "${o.layer}"`);
        const l = hits.find((x) => x.w > 0 && x.h > 0) ?? hits[0];
        rect = [l.x, l.y, l.w, l.h];
        who = { layer: l.namespace, monitor: l.mon };
      } else if (o.region) {
        const m = /^\s*(-?\d+),(-?\d+)\s+(\d+)x(\d+)\s*$/.exec(String(o.region));
        if (!m) throw new Error('region: "x,y WxH" in global layout pixels');
        rect = m.slice(1).map(Number);
        who = { region: o.region };
      } else throw new Error("shot needs a window, a layer or a region; a whole-desktop shot is not taken");
      if (rect) {
        await guardRegion(rect, o);
        file ??= o.out ? home(o.out) : outFile(settings, o.name || who.class || who.layer || "region", "png");
        const g = await exec("grim", ["-g", `${rect[0]},${rect[1]} ${rect[2]}x${rect[3]}`, file], { timeoutMs: 20_000 });
        if (g.code !== 0) throw new Error(`grim could not capture ${rect.join(",")}: ${(g.err || g.out).trim().slice(0, 200)}`);
      }
      const checks = await checkFrame(file, { size: o.size });
      remember(settings, { kind: "still", file, app: who.class ?? who.layer ?? null, size: `${checks.width}x${checks.height}`, staged: false, problems: checks.problems });
      return withRecovered(rec, { file, of: who, checks: brief(checks) });
    },

    /** A frame of one window on a temporary headless output at `size`, everything put back afterwards (needs act). */
    async stage(o = {}) {
      if (!act) notInThisAsk("screens.stage (a headless output, a window moved onto it)");
      const rec = await leftover();
      if (rec?.running) throw new Error(`a stage is already running (pid ${rec.pid}, since ${rec.started}); wait for it`);
      const p = await prepare(o);
      const id = newJob("still", p, settings);
      const j = await waitJob(id, Number(o.wait ?? 45));
      return withRecovered(rec, summary(j));
    },

    /**
     * A clip. With size (and a window or launch) the window is staged, which needs act; with only a
     * window or region it records what is on screen and changes nothing. seconds ≤ 60, fps ≤ 30.
     */
    async record(o = {}) {
      const rec = await leftover();
      if (o.size || o.launch) {
        if (!act) notInThisAsk("screens.record on a stage (a headless output, a window moved onto it)");
        if (rec?.running) throw new Error(`a stage is already running (pid ${rec.pid}); wait for it`);
        const p = await prepare(o);
        for (const st of p.steps ?? []) if (!HERDR_COMMANDS.includes(st.command)) deny(`step ${st.command}: a clip step runs only ${HERDR_COMMANDS.join(", ")}`);
        const id = newJob("clip", p, settings);
        return withRecovered(rec, summary(await waitJob(id, Number(o.wait ?? 50))));
      }
      if (o.steps?.length) deny("steps change herdr-app while it records: stage it (give a size), so they are put back");
      let toplevel = null;
      if (o.window) {
        const w = pickWindow(await h.clients(), o.window);
        guardWindow(w, o);
        toplevel = w.stableId;
        o = { ...o, name: o.name ?? w.class };
      } else if (o.region) await guardRegion(o.region, o);
      else throw new Error("record needs a window, a region, or a size and a window or launch to stage");
      const id = newJob("clip", { ...o, toplevel }, settings);
      return withRecovered(rec, summary(await waitJob(id, Number(o.wait ?? 50))));
    },

    /** The measured checks on a frame or a clip. ocr (default true) adds text, cut and low-contrast lines and `expect`. */
    async check(file, o = {}) {
      const f = home(file);
      if (!fs.existsSync(f)) throw new Error(`no file ${f}`);
      if (/\.(mp4|webm|mkv|mov|gif)$/i.test(f)) {
        const info = await measureClip(f);
        const dir = f.replace(/\.[^.]+$/, "-frames");
        const fr = await frames(f, dir, Number(o.frames ?? 6), info.duration);
        const sheet = fr.length ? await contactSheet(path.join(dir, "sheet.png"), fr) : null;
        const each = [];
        for (const x of fr) each.push({ t: x.t, file: x.file, ...brief(await checkFrame(x.file, { size: o.size })) });
        return { ...info, sheet, frames: each.map(({ t, file, problems, blank, black }) => ({ t, file, problems, blank, black })) };
      }
      const c = await checkFrame(f, { size: o.size, ocr: o.ocr !== false, expect: list(o.expect), sparse: !!o.sparse });
      for (const k of ["text", "clippedAtEdge", "cutShort", "lowContrast"]) for (const x of c[k] ?? []) x.text = mask(x.text);
      c.problems = c.problems.map(mask);
      return brief(c);
    },

    /** A vision model (Claude Haiku by default, through the claude CLI) looks at frames: a question, and with taste: true the taste file's visual verdicts. */
    async look(files, o = {}) {
      const model = lookModel(o, settings);
      const id = newJob("look", { files: list(files), question: o.question, taste: o.taste, model }, settings);
      return summary(await waitJob(id, Number(o.wait ?? 50)));
    },

    /** A job's state; waits up to `seconds` (≤ 55) while it runs. */
    async wait(id, seconds = 50) {
      return summary(await waitJob(id, seconds));
    },

    /** Whether a stage is up, and how the last one was put back. */
    async status() {
      const j = readJson(paths.journal());
      const last = readJson(paths.last());
      return {
        stageUp: !!j,
        stage: j ? { pid: j.pid, started: j.started, steps: j.steps.map((x) => x.kind) } : null,
        lastStage: last ? { started: last.started, finished: last.finished, restored: last.restored } : null,
      };
    },

    /** Put back a stage that was left (needs act). Usually not needed: every call does it first. */
    async restore() {
      if (!act) notInThisAsk("screens.restore");
      const r = await leftover();
      return r ?? { nothingLeft: true, last: readJson(paths.last())?.restored ?? null };
    },

    /** The latest captures from the shots folder's index: file, kind, app, size, problems. */
    recent({ limit = 10 } = {}) {
      const f = path.join(home(settings.SHOTS_DIR || "~/Pictures/screens"), "index.jsonl");
      if (!fs.existsSync(f)) return [];
      return fs.readFileSync(f, "utf8").trim().split("\n").slice(-limit).map((l) => JSON.parse(l)).reverse();
    },
  };

  /** Check what a stage would do before a job starts: the size, the window and the refusals. */
  async function prepare(o) {
    parseSize(o.size ?? "");
    const p = { ...o };
    if (o.window) {
      const w = pickWindow(await h.clients(), o.window);
      guardWindow(w, o);
      p.window = w.address;
      p.name ??= w.class;
    } else if (!o.launch) throw new Error("stage needs a window or a launch command");
    for (const c of o.herdr ?? []) if (!HERDR_COMMANDS.includes(c.command)) deny(`herdr-app ${c.command}: a stage runs only ${HERDR_COMMANDS.join(", ")}`);
    return p;
  }

  return api;
}

/** A job as the investigator needs it: done with its result, failed with why and the restore, or still running. */
function summary(j) {
  if (!j) return null;
  const base = { job: j.id, kind: j.kind, status: j.status };
  if (j.status === "done") return { ...base, ...j.result };
  if (j.status === "failed") return { ...base, error: j.error, restore: j.restore ?? null };
  const since = j.started ?? j.queued;
  return { ...base, runningFor: Math.round((Date.now() - Date.parse(since)) / 1000), next: `screens.wait("${j.id}")` };
}
