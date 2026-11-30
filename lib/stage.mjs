// A stage: a temporary headless Hyprland output at an exact size and scale 1, with one window on it
// filling it, so a frame or a clip of that window comes out at the size asked for.
//
// Nothing on the desktop may stay changed. Before each change the stage writes what undoes it to a
// journal file (steps, newest last); restore() undoes them newest first and is safe to run twice.
// The runner restores in a finally, on SIGTERM, SIGINT and SIGHUP, and a detached watchdog restores
// the journal if the runner dies any other way; every call of the kit also restores a journal whose
// runner is gone. After restoring, the desktop is compared with the snapshot taken before the
// first change, and every difference is reported.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { diffSnapshots, luaStr, sleep, snapshot } from "./hypr.mjs";
import { denied } from "./guard.mjs";

export const STAGE_OUTPUT = "SCREENS-STAGE";
// The window goes to a special workspace shown on the stage: scripts that move windows off
// workspaces outside their numbered set (a common Hyprland setup) leave special ones alone.
export const STAGE_SPECIAL = "screens-stage";
export const HERDR_COMMANDS = ["space.select", "tab.select", "layout.switch", "app.zoom_in", "app.zoom_out", "app.zoom_reset"];
const MAX_FILE = 1 << 20;

/** "1600x1000" → { w, h }, within what an output can be. */
export function parseSize(s) {
  const m = /^\s*(\d{2,5})\s*[x×]\s*(\d{2,5})\s*$/.exec(String(s ?? ""));
  if (!m) throw new Error(`size "${s}": give it as WIDTHxHEIGHT in pixels, like 1600x1000`);
  const w = Number(m[1]), h = Number(m[2]);
  if (w < 320 || h < 240 || w > 7680 || h > 4320) throw new Error(`size ${w}x${h}: a stage is between 320x240 and 7680x4320`);
  if (w % 2 || h % 2) throw new Error(`size ${w}x${h}: use even numbers (a video needs them)`);
  return { w, h };
}

export const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
export function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  fs.renameSync(tmp, f);
}
export const alive = (pid) => {
  try {
    return !!pid && (process.kill(pid, 0), true);
  } catch (e) {
    return e.code === "EPERM";
  }
};

const wsSelector = (w) => (w.workspaceId > 0 ? String(w.workspaceId) : w.workspace);
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** herdr-app through its own CLI: what it shows, and the few commands a stage may run. */
export function makeHerdr(exec) {
  const run = async (args) => {
    const r = await exec("herdr-app", args, { timeoutMs: 15_000 });
    let j = null;
    try {
      j = JSON.parse(r.out);
    } catch {}
    if (r.code !== 0 || j?.error) throw new Error(`herdr-app ${args[0]} ${args[1] ?? ""}: ${j?.error ?? (r.err || r.out).trim().slice(0, 300)}`);
    return j;
  };
  const herdr = {
    status: () => run(["status"]),
    do: (command, args = {}) => {
      if (!HERDR_COMMANDS.includes(command)) throw new Error(`herdr-app ${command} is not one a stage runs: it can put back only ${HERDR_COMMANDS.join(", ")}`);
      return run(Object.keys(args).length ? ["do", command, JSON.stringify(args)] : ["do", command]);
    },
    /** Set the app's zoom: back to 1, then one 0.1 step at a time, then checked. */
    async zoomTo(z) {
      const target = Math.round(Number(z) * 10) / 10;
      if (!(target >= 0.5 && target <= 3)) throw new Error(`herdr-app zoom ${z}: between 0.5 and 3`);
      let now = (await herdr.status()).zoom;
      if (Math.abs(now - target) < 0.01) return now;
      await herdr.do("app.zoom_reset");
      now = 1;
      for (let i = 0; i < 40 && Math.abs(now - target) >= 0.01; i++) {
        await herdr.do(now < target ? "app.zoom_in" : "app.zoom_out");
        now = (await herdr.status()).zoom;
      }
      if (Math.abs(now - target) >= 0.01) throw new Error(`herdr-app zoom stayed at ${now}, not ${target}`);
      return now;
    },
  };
  return herdr;
}

/** Undo every step in the journal, newest first. Each step is tried even when another fails. */
export async function restore(journal, { h, exec, herdr, log = () => {} }) {
  const errors = [];
  const steps = [...(journal.steps ?? [])].reverse();
  const live = async () => (await h.monitors()).map((m) => m.name);
  for (const s of steps) {
    try {
      if (s.kind === "herdr") {
        const now = await herdr.status();
        if (Math.abs(now.zoom - s.status.zoom) >= 0.01) await herdr.zoomTo(s.status.zoom);
        if (s.status.layout && now.layout !== s.status.layout) await herdr.do("layout.switch", { name: s.status.layout });
        if (s.status.space && now.space !== s.status.space) await herdr.do("space.select", { id: s.status.space });
        if (s.status.tab && (await herdr.status()).tab !== s.status.tab) await herdr.do("tab.select", { id: s.status.tab });
      } else if (s.kind === "launched") {
        const w = (await h.clients()).find((c) => c.address === s.address);
        if (w) {
          await h.closeWindow(s.address).catch(() => {});
          await sleep(800);
          if (w.pid > 1 && alive(w.pid)) process.kill(w.pid, "SIGTERM");
        }
      } else if (s.kind === "window") {
        await putBack(h, s);
      } else if (s.kind === "zoom") {
        if (Math.abs((await h.zoom()) - s.value) > 1e-6) await h.setZoom(s.value);
      } else if (s.kind === "special") {
        await hideSpecial(h);
      } else if (s.kind === "output") {
        if ((await live()).includes(s.name)) await h.removeOutput(s.name);
        await sleep(300);
        // A special workspace on a removed output moves to another monitor and shows there.
        await hideSpecial(h);
      } else if (s.kind === "files") {
        for (const f of s.files) {
          const now = fs.existsSync(f.path) ? sha(fs.readFileSync(f.path)) : null;
          if (now !== f.sha) {
            fs.writeFileSync(f.path, Buffer.from(f.content, "base64"));
            log(`wrote back ${f.path}`);
          }
        }
      } else if (s.kind === "service") {
        const r = await exec("systemctl", ["--user", "start", s.unit], { timeoutMs: 20_000 });
        if (r.code !== 0) throw new Error(`systemctl --user start ${s.unit}: ${(r.err || r.out).trim().slice(0, 200)}`);
      } else if (s.kind === "view") {
        const active = (await h.activeWindow())?.address ?? null;
        const clients = await h.clients();
        if (s.active && active !== s.active && clients.some((c) => c.address === s.active)) await h.focusWindow(s.active);
        const mons = await h.monitors();
        const inside = (p) => mons.some((m) => p.x >= m.x && p.y >= m.y && p.x < m.x + m.width / m.scale && p.y < m.y + m.height / m.scale);
        const cur = await h.cursor().catch(() => null);
        if (s.cursor && cur && !inside(cur)) await h.moveCursor(s.cursor.x, s.cursor.y);
      }
    } catch (e) {
      errors.push(`${s.kind}${s.address ? " " + s.address : s.name ? " " + s.name : s.unit ? " " + s.unit : ""}: ${e.message}`);
    }
  }
  return errors;
}

/** Hide the stage's special workspace wherever a monitor shows it. */
async function hideSpecial(h) {
  for (const m of await h.monitors()) {
    if (m.specialWorkspace?.name !== `special:${STAGE_SPECIAL}`) continue;
    if (!m.focused) await h.focusMonitor(m.name);
    await h.toggleSpecial(STAGE_SPECIAL);
    await sleep(200);
  }
}

const order = (list) => [...list].sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]).map((x) => x.address);

/**
 * Moving back puts a tiled window at the end of its workspace's layout. Swap it with its neighbour,
 * one place at a time, until the tiled windows are in their order from before (positions alone can
 * differ by a scrolling layout's view, which the final focus puts back). A maximized or fullscreen
 * window cannot be swapped, so this runs before its fullscreen state is set again.
 */
async function reorder(h, s) {
  const want = order([{ address: s.address, at: s.at }, ...(s.peers ?? [])]);
  if (want.length < 2) return;
  const current = async () => order((await h.clients()).filter((c) => c.workspace?.name === s.workspace && !c.floating && want.includes(c.address)));
  for (let i = 0; i < 12; i++) {
    const now = await current();
    if (now.length !== want.length || now.join() === want.join()) return;
    const at = now.indexOf(s.address), goal = want.indexOf(s.address);
    if (at === goal) return;
    await h.swap(s.address, now[at > goal ? at - 1 : at + 1]);
    await sleep(150);
  }
}

/** A window back on its workspace, in its place in the tiling, floating or not, maximized or not. */
async function putBack(h, s) {
  const find = async () => (await h.clients()).find((c) => c.address === s.address);
  let w = await find();
  if (!w) return;
  if (w.fullscreen) await h.fullscreenState(s.address, 0, 0);
  if (w.workspace?.name !== s.workspace) await h.moveWindow(s.address, wsSelector(s));
  await sleep(250);
  w = await find();
  if (!!w.floating !== s.floating) await h.setFloating(s.address, s.floating);
  if (s.floating) await h.placeWindow(s.address, s.at, s.size);
  else await reorder(h, s);
  if (s.fullscreen) await h.fullscreenState(s.address, s.fullscreen, s.fullscreenClient ?? 0);
  await sleep(200);
}

/**
 * Put one window (or a launched program) on a stage, run `capture`, and put everything back.
 * Returns { result, restore: { ok, diffs, errors } }; a failure in capture is thrown after the restore.
 */
export async function withStage(o, { h, exec, herdr, journalPath, log = () => {}, capture }) {
  const { w, h: hh } = parseSize(o.size);
  if (!o.window && !o.launch) throw new Error("a stage needs a window (its address, or a class or title) or a launch command");
  if (o.herdr?.length || o.zoom != null) for (const c of o.herdr ?? []) if (!HERDR_COMMANDS.includes(c.command)) throw new Error(`herdr-app ${c.command}: a stage runs only ${HERDR_COMMANDS.join(", ")}, the ones it can put back`);

  const before = await snapshot(h);
  if (before.monitors.some((m) => m.name === STAGE_OUTPUT)) throw new Error(`an output named ${STAGE_OUTPUT} is already there: a stage is running or was left behind; run screens.restore() first`);
  let target = null;
  if (o.window) {
    target = pickWindow(await h.clients(), o.window);
    const why = denied(target);
    if (why) throw new Error(`not allowed: the window ${target.class} (${target.address}) is refused: ${why}`);
  }
  const isHerdr = target?.class === "herdr-app" || /^herdr-app\b/.test(o.launch ?? "");
  if ((o.herdr?.length || o.zoom != null) && !isHerdr) throw new Error("herdr commands and zoom are for a herdr-app window");

  const journal = { pid: process.pid, started: new Date().toISOString(), output: STAGE_OUTPUT, before, steps: [] };
  const step = (s) => {
    journal.steps.push(s);
    writeJson(journalPath, journal);
  };
  step({ kind: "view", active: before.active, cursor: before.cursor });

  let result, failure;
  try {
    // Programs that rewrite monitor config when an output appears are paused, and their files kept.
    for (const unit of o.holdServices ?? []) {
      const r = await exec("systemctl", ["--user", "is-active", unit], { timeoutMs: 10_000 });
      if (r.out.trim() !== "active") continue;
      step({ kind: "service", unit });
      const s = await exec("systemctl", ["--user", "stop", unit], { timeoutMs: 20_000 });
      if (s.code !== 0) throw new Error(`systemctl --user stop ${unit}: ${(s.err || s.out).trim().slice(0, 200)}`);
    }
    const files = (o.restoreFiles ?? []).filter((f) => fs.existsSync(f) && fs.statSync(f).size <= MAX_FILE).map((f) => {
      const buf = fs.readFileSync(f);
      return { path: f, sha: sha(buf), content: buf.toString("base64") };
    });
    if (files.length) step({ kind: "files", files });

    // The output, to the right of everything, at the exact size and scale 1.
    const right = Math.max(0, ...before.monitors.map((m) => m.x + Math.ceil(m.width / (m.scale || 1))));
    step({ kind: "output", name: STAGE_OUTPUT });
    await h.createOutput(STAGE_OUTPUT);
    await sleep(400);
    await h.monitorRule(STAGE_OUTPUT, w, hh, right + 1000, 0);
    let mon;
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      mon = (await h.monitors()).find((m) => m.name === STAGE_OUTPUT);
      if (mon && mon.width === w && mon.height === hh && mon.scale === 1) break;
    }
    if (!mon || mon.width !== w || mon.height !== hh || mon.scale !== 1) throw new Error(`the stage came up at ${mon ? `${mon.width}x${mon.height} scale ${mon.scale}` : "nothing"}, not ${w}x${hh} scale 1`);
    // The new output must not have taken a workspace from another monitor.
    const now = await h.workspaces();
    for (const ws of before.workspaces) {
      const n = now.find((x) => x.name === ws.name);
      if (n && n.monitor !== ws.monitor) await h.moveWorkspace(ws.id > 0 ? String(ws.id) : ws.name, ws.monitor);
    }
    if (Math.abs(before.zoom - 1) > 1e-6) {
      step({ kind: "zoom", value: before.zoom });
      await h.setZoom(1);
    }

    const special = `special:${STAGE_SPECIAL}`;
    step({ kind: "special" });
    if (o.launch) {
      const known = new Set((await h.clients()).map((c) => c.address));
      await h.launch(o.launch, special);
      for (let i = 0; i < 50 && !target; i++) {
        await sleep(200);
        target = (await h.clients()).find((c) => !known.has(c.address));
      }
      if (!target) throw new Error(`no window opened within 10 s after launching: ${o.launch}`);
      step({ kind: "launched", address: target.address });
      if (target.workspace?.name !== special) await h.moveWindow(target.address, special);
    } else {
      const t = before.windows.find((x) => x.address === target.address);
      const peers = before.windows.filter((x) => x.workspace === t.workspace && !x.floating && x.address !== t.address).map((x) => ({ address: x.address, at: x.at }));
      step({ kind: "window", ...t, peers });
      await h.moveWindow(target.address, special);
    }
    await sleep(250);
    await h.showSpecial(STAGE_OUTPUT, STAGE_SPECIAL);
    await sleep(250);
    await h.fullscreenState(target.address, 2, 0);

    if (isHerdr && (o.herdr?.length || o.zoom != null)) {
      step({ kind: "herdr", status: pickHerdr(await herdr.status()) });
      if (o.zoom != null) await herdr.zoomTo(o.zoom);
      for (const c of o.herdr ?? []) {
        const { command, ...args } = c;
        await herdr.do(command, args);
        await sleep(300);
      }
    }
    let fill = null;
    for (let i = 0; i < 15; i++) {
      await sleep(150);
      fill = (await h.clients()).find((c) => c.address === target.address);
      if (fill && fill.size[0] === w && fill.size[1] === hh) break;
    }
    if (fill?.monitor !== mon.id) throw new Error(`the window did not reach the stage (it is on monitor ${fill?.monitor}, workspace ${fill?.workspace?.name})`);
    const stage = { output: STAGE_OUTPUT, size: `${w}x${hh}`, window: { address: target.address, class: target.class, stableId: fill.stableId }, filled: !!fill && fill.size[0] === w && fill.size[1] === hh, windowSize: fill?.size ?? null };
    log(`stage ${stage.size} ready with ${target.class}`);
    result = await capture(stage);
  } catch (e) {
    failure = e;
  }

  const errors = await restore(journal, { h, exec, herdr, log });
  await sleep(500);
  const after = await snapshot(h);
  const diffs = diffSnapshots(before, after, { ignoreOutputs: [STAGE_OUTPUT], ignoreWindows: journal.steps.filter((s) => s.kind === "launched").map((s) => s.address) });
  const restored = { ok: !errors.length && !diffs.length, diffs, errors };
  finishJournal(journalPath, journal, restored);
  if (failure) {
    failure.restore = restored;
    throw failure;
  }
  return { result, restore: restored };
}

/** The journal has been restored: keep it beside as last-stage.json with the outcome, for `screens.restore()` to report. */
export function finishJournal(journalPath, journal, restored) {
  writeJson(path.join(path.dirname(journalPath), "last-stage.json"), { ...journal, finished: new Date().toISOString(), restored });
  fs.rmSync(journalPath, { force: true });
}

/** A journal left by a runner that is gone: undo it, compare with its snapshot, and say what is still different. */
export async function recover(journalPath, deps) {
  const j = readJson(journalPath);
  if (!j) return null;
  if (alive(j.pid) && j.pid !== process.pid) return { running: true, pid: j.pid, started: j.started };
  const errors = await restore(j, deps);
  await sleep(500);
  const after = await snapshot(deps.h);
  const diffs = diffSnapshots(j.before, after, { ignoreOutputs: [j.output], ignoreWindows: j.steps.filter((s) => s.kind === "launched").map((s) => s.address) });
  const restored = { ok: !errors.length && !diffs.length, diffs, errors, recovered: true, started: j.started };
  finishJournal(journalPath, j, restored);
  return restored;
}

const pickHerdr = (s) => ({ zoom: s.zoom, space: s.space, tab: s.tab, layout: s.layout });

/** One window from an address, or a class or title (exact class first, then a part of either). */
export function pickWindow(clients, sel) {
  const q = String(sel).trim();
  if (/^0x[0-9a-f]+$/i.test(q)) {
    const w = clients.find((c) => c.address === q);
    if (!w) throw new Error(`no window ${q}`);
    return w;
  }
  const lc = q.toLowerCase();
  let hits = clients.filter((c) => (c.class ?? "").toLowerCase() === lc || (c.initialClass ?? "").toLowerCase() === lc);
  if (!hits.length) hits = clients.filter((c) => `${c.class} ${c.title}`.toLowerCase().includes(lc));
  if (!hits.length) throw new Error(`no window matches "${q}" (classes open: ${[...new Set(clients.map((c) => c.class).filter(Boolean))].join(", ")})`);
  if (hits.length > 1) throw new Error(`${hits.length} windows match "${q}": ${hits.map((c) => `${c.class} ${c.address}`).join(", ")}; pass the address`);
  return hits[0];
}

export { luaStr };
