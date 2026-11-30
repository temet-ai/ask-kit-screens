// Hyprland through hyprctl: the state a stage records before it changes anything, and the few
// dispatches it needs. Every call goes through one exec function so the tests can replace it.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Run a program: no shell, a timeout, stdin closed unless input is given. */
export function realExec(cmd, args, { timeoutMs = 15_000, input, env } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 << 20, encoding: "utf8", env: { ...process.env, ...hyprEnv(), ...env } }, (err, stdout, stderr) => {
      if (err?.code === "ENOENT") resolve({ code: 127, out: "", err: `${cmd} is not installed` });
      else resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: String(stdout), err: String(stderr).slice(0, 4000), ...(err?.killed ? { timedOut: true } : {}) });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

// The ask server may start outside the desktop session, or outlive a Hyprland restart and keep a
// stale signature: use the instance whose Hyprland still runs (its pid is in hyprland.lock).
export function hyprEnv(env = process.env) {
  const dir = path.join(env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`, "hypr");
  const live = (n) => {
    try {
      const pid = Number(fs.readFileSync(path.join(dir, n, "hyprland.lock"), "utf8").split("\n")[0]);
      if (!Number.isInteger(pid) || pid <= 0) return false;
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e?.code === "EPERM";
    }
  };
  if (env.HYPRLAND_INSTANCE_SIGNATURE && live(env.HYPRLAND_INSTANCE_SIGNATURE)) return {};
  try {
    const ins = fs.readdirSync(dir).filter(live).map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
    if (ins) return { HYPRLAND_INSTANCE_SIGNATURE: ins.n, WAYLAND_DISPLAY: env.WAYLAND_DISPLAY ?? "wayland-1" };
  } catch {}
  return {};
}

export const luaStr = (s) => JSON.stringify(String(s));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeHypr(exec = realExec) {
  const run = async (args, o) => {
    const r = await exec("hyprctl", args, o);
    if (r.code !== 0) throw new Error(`hyprctl ${args.join(" ").slice(0, 120)}: ${(r.err || r.out).trim().slice(0, 300) || `exit ${r.code}`}`);
    return r.out;
  };
  const json = async (what) => {
    const out = await run(["-j", ...what]);
    try {
      return JSON.parse(out);
    } catch {
      throw new Error(`hyprctl ${what.join(" ")} did not answer with JSON: ${out.trim().slice(0, 200)} (is Hyprland running?)`);
    }
  };
  const ok = async (args) => {
    const out = (await run(args)).trim();
    if (out && out !== "ok") throw new Error(`hyprctl ${args.join(" ").slice(0, 160)}: ${out.slice(0, 300)}`);
    return "ok";
  };
  const h = {
    monitors: () => json(["monitors", "all"]),
    workspaces: () => json(["workspaces"]),
    clients: () => json(["clients"]),
    activeWindow: async () => {
      const w = await json(["activewindow"]);
      return w && w.address ? w : null;
    },
    layers: () => json(["layers"]),
    cursor: () => json(["cursorpos"]),
    zoom: async () => {
      const o = await json(["getoption", "cursor:zoom_factor"]);
      return Number(o.float ?? o.int ?? 1);
    },
    eval: (lua) => ok(["eval", lua]),
    dispatch: (lua) => ok(["dispatch", lua]),
    setZoom: (z) => ok(["eval", `hl.config({ cursor = { zoom_factor = ${Number(z)} } })`]),
    createOutput: (name) => ok(["output", "create", "headless", name]),
    removeOutput: (name) => ok(["output", "remove", name]),
    monitorRule: (name, w, hgt, x, y) =>
      ok(["eval", `hl.monitor({ output = ${luaStr(name)}, mode = ${luaStr(`${w}x${hgt}@60`)}, position = ${luaStr(`${x}x${y}`)}, scale = 1 })`]),
    moveWindow: (address, workspace) =>
      h.dispatch(`hl.dsp.window.move({ workspace = ${luaStr(workspace)}, follow = false, window = ${luaStr("address:" + address)} })`),
    fullscreenState: (address, internal, client) =>
      h.dispatch(`hl.dsp.window.fullscreen_state({ internal = ${Number(internal)}, client = ${Number(client)}, action = "set", window = ${luaStr("address:" + address)} })`),
    setFloating: (address, on) => h.dispatch(`hl.dsp.window.float({ action = ${on ? '"enable"' : '"disable"'}, window = ${luaStr("address:" + address)} })`),
    placeWindow: async (address, [x, y], [w, hh]) => {
      await h.dispatch(`hl.dsp.window.resize({ x = ${w}, y = ${hh}, relative = false, window = ${luaStr("address:" + address)} })`);
      await h.dispatch(`hl.dsp.window.move({ x = ${x}, y = ${y}, relative = false, window = ${luaStr("address:" + address)} })`);
    },
    swap: (address, target) => h.dispatch(`hl.dsp.window.swap({ target = ${luaStr("address:" + target)}, window = ${luaStr("address:" + address)} })`),
    focusWindow: (address) => h.dispatch(`hl.dsp.focus({ window = ${luaStr("address:" + address)} })`),
    focusMonitor: (name) => h.dispatch(`hl.dsp.focus({ monitor = ${luaStr(name)} })`),
    toggleSpecial: (name) => h.dispatch(`hl.dsp.workspace.toggle_special(${luaStr(name)})`),
    showSpecial: (monitor, name) => h.eval(`hl.get_monitor(${luaStr(monitor)}):set_special_workspace({ workspace = ${luaStr("special:" + name)} })`),
    focusWorkspace: (id) => h.dispatch(`hl.dsp.focus({ workspace = ${luaStr(id)}, on_current_monitor = false })`),
    moveWorkspace: (workspace, monitor) => h.dispatch(`hl.dsp.workspace.move({ workspace = ${luaStr(workspace)}, monitor = ${luaStr(monitor)} })`),
    moveCursor: (x, y) => h.dispatch(`hl.dsp.cursor.move({ x = ${Math.round(x)}, y = ${Math.round(y)} })`),
    closeWindow: (address) => h.dispatch(`hl.dsp.window.close({ window = ${luaStr("address:" + address)} })`),
    launch: (command, workspace) => h.dispatch(`hl.dsp.exec_cmd(${luaStr(command)}, { workspace = ${luaStr(`${workspace} silent`)} })`),
  };
  return h;
}

/** The part of the desktop a stage may change, in a form two snapshots can be compared in. */
export async function snapshot(h) {
  const [monitors, workspaces, clients, active, zoom, cursor] = await Promise.all([h.monitors(), h.workspaces(), h.clients(), h.activeWindow(), h.zoom(), h.cursor().catch(() => null)]);
  return {
    monitors: monitors.map((m) => ({ name: m.name, width: m.width, height: m.height, scale: m.scale, x: m.x, y: m.y, disabled: !!m.disabled, workspace: m.activeWorkspace?.name ?? null, special: m.specialWorkspace?.name || null, focused: !!m.focused })),
    workspaces: workspaces.map((w) => ({ id: w.id, name: w.name, monitor: w.monitor })),
    windows: clients.map((c) => ({ address: c.address, class: c.class, pid: c.pid, stableId: c.stableId ?? null, workspace: c.workspace?.name ?? null, workspaceId: c.workspace?.id ?? null, at: c.at, size: c.size, floating: !!c.floating, fullscreen: c.fullscreen ?? 0, fullscreenClient: c.fullscreenClient ?? 0, mapped: c.mapped !== false, hidden: !!c.hidden })),
    active: active?.address ?? null,
    zoom,
    cursor: cursor && Number.isFinite(cursor.x) ? { x: cursor.x, y: cursor.y } : null,
  };
}

/** What differs between the desktop before and after, in words. Windows that closed or opened on their own are not differences. */
export function diffSnapshots(before, after, { ignoreOutputs = [], ignoreWindows = [] } = {}) {
  const diffs = [];
  const mon = (s) => new Map(s.monitors.filter((m) => !ignoreOutputs.includes(m.name)).map((m) => [m.name, m]));
  const mb = mon(before), ma = mon(after);
  for (const [n, m] of mb) {
    const a = ma.get(n);
    if (!a) diffs.push(`monitor ${n} is gone`);
    else for (const k of ["width", "height", "scale", "x", "y", "disabled", "workspace", "special"]) if (a[k] !== m[k]) diffs.push(`monitor ${n} ${k} was ${m[k]}, now ${a[k]}`);
  }
  for (const n of ma.keys()) if (!mb.has(n)) diffs.push(`monitor ${n} was not there before`);
  for (const n of after.monitors.map((m) => m.name)) if (ignoreOutputs.includes(n)) diffs.push(`the stage output ${n} is still there`);
  const wsb = new Map(before.workspaces.map((w) => [w.name, w.monitor]));
  for (const w of after.workspaces) {
    if (ignoreOutputs.includes(w.monitor)) continue;
    if (!wsb.has(w.name)) diffs.push(`workspace ${w.name} on ${w.monitor} was not there before`);
    else if (wsb.get(w.name) !== w.monitor) diffs.push(`workspace ${w.name} was on ${wsb.get(w.name)}, now on ${w.monitor}`);
  }
  const wa = new Map(after.windows.map((w) => [w.address, w]));
  for (const w of before.windows) {
    if (ignoreWindows.includes(w.address)) continue;
    const a = wa.get(w.address);
    if (!a) continue;
    const name = `window ${w.class || "(no class)"} ${w.address}`;
    if (a.workspace !== w.workspace) diffs.push(`${name} was on workspace ${w.workspace}, now ${a.workspace}`);
    if (a.floating !== w.floating) diffs.push(`${name} was ${w.floating ? "floating" : "tiled"}, now ${a.floating ? "floating" : "tiled"}`);
    if (a.fullscreen !== w.fullscreen) diffs.push(`${name} fullscreen was ${w.fullscreen}, now ${a.fullscreen}`);
    if (String(a.at) !== String(w.at) || String(a.size) !== String(w.size)) diffs.push(`${name} was at ${w.at} size ${w.size}, now at ${a.at} size ${a.size}`);
  }
  if (Math.abs((after.zoom ?? 1) - (before.zoom ?? 1)) > 1e-6) diffs.push(`zoom was ${before.zoom}, now ${after.zoom}`);
  if (before.active && after.active !== before.active && wa.has(before.active)) diffs.push(`focus was on ${before.active}, now on ${after.active}`);
  return diffs;
}
