// A small stand-in for Hyprland: monitors, workspaces and windows that the stage code moves around,
// with the quirks the real one has (a new headless output at the wrong scale, a window moved back
// landing at the end of the tiling, a special workspace that follows a removed output and shows).
export function fakeDesktop() {
  const st = {
    monitors: [{ id: 1, name: "ANKH-1", width: 1920, height: 1080, scale: 1, x: 0, y: 0, ws: 1, special: null, focused: true }],
    windows: [
      { address: "0xa1", class: "herdr-app", title: "Herdr", ws: 1, order: 0, floating: false, fullscreen: 1, fullscreenClient: 0, stableId: "1001", pid: 101 },
      { address: "0xa2", class: "luggage", title: "Luggage", ws: 1, order: 1, floating: false, fullscreen: 0, fullscreenClient: 0, stableId: "1002", pid: 102 },
      { address: "0xa4", class: "dibbler", title: "Sausages", ws: 1, order: 2, floating: false, fullscreen: 0, fullscreenClient: 0, stableId: "1004", pid: 104 },
      { address: "0xa3", class: "librarian", title: "Ook", ws: 2, order: 0, floating: true, fullscreen: 0, fullscreenClient: 0, stableId: "1003", pid: 103, at: [100, 100], size: [600, 400] },
    ],
    names: { 1: "home", 2: "slack" },
    active: "0xa1",
    zoom: 1,
    nextMon: 0,
    calls: [],
    herdr: { zoom: 1.1, space: "sp1", tab: "tb1", layout: "main" },
  };
  const wsName = (id) => (id < 0 ? "special:screens-stage" : st.names[id] ?? String(id));
  const monOfWs = (id) => {
    if (id < 0) return st.monitors.find((m) => m.special === id) ?? st.monitors.find((m) => m.focused);
    const shown = st.monitors.find((m) => m.ws === id);
    return shown ?? st.monitors[0];
  };
  const layout = (w) => {
    const m = monOfWs(w.ws);
    if (w.fullscreen === 2) return { at: [m.x, m.y], size: [m.width, m.height] };
    if (w.fullscreen === 1) return { at: [m.x, m.y], size: [m.width, m.height - 72] };
    if (w.floating) return { at: w.at, size: w.size };
    const peers = st.windows.filter((x) => x.ws === w.ws && !x.floating).sort((a, b) => a.order - b.order);
    const i = peers.indexOf(w);
    const width = Math.round(m.width / peers.length);
    return { at: [m.x + i * width, m.y], size: [width, m.height - 72] };
  };
  const client = (w) => {
    const m = monOfWs(w.ws);
    return { address: w.address, class: w.class, initialClass: w.class, title: w.title, workspace: { id: w.ws, name: wsName(w.ws) }, monitor: m.id, ...layout(w), floating: w.floating, fullscreen: w.fullscreen, fullscreenClient: w.fullscreenClient, stableId: w.stableId, pid: w.pid, hidden: false, mapped: true };
  };
  const find = (a) => st.windows.find((w) => w.address === a);
  const rec = (name) => (...args) => (st.calls.push([name, ...args]), "ok");
  const h = {
    st,
    monitors: async () => st.monitors.map((m) => ({ id: m.id, name: m.name, width: m.width, height: m.height, scale: m.scale, x: m.x, y: m.y, disabled: false, focused: m.focused, activeWorkspace: { id: m.ws, name: wsName(m.ws) }, specialWorkspace: m.special ? { id: m.special, name: wsName(m.special) } : { id: 0, name: "" } })),
    workspaces: async () => {
      const ids = new Set([...st.windows.map((w) => w.ws), ...st.monitors.map((m) => m.ws), ...st.monitors.filter((m) => m.special).map((m) => m.special)]);
      return [...ids].map((id) => ({ id, name: wsName(id), monitor: monOfWs(id).name }));
    },
    clients: async () => st.windows.map(client),
    activeWindow: async () => (st.active ? client(find(st.active)) : null),
    layers: async () => ({}),
    cursor: async () => ({ x: 10, y: 10 }),
    zoom: async () => st.zoom,
    eval: rec("eval"),
    dispatch: rec("dispatch"),
    setZoom: async (z) => ((st.zoom = z), "ok"),
    createOutput: async (name) => {
      st.monitors.push({ id: st.nextMon++, name, width: 1920, height: 1080, scale: 0.8, x: 1920, y: 0, ws: 11, special: null, focused: false });
      return "ok";
    },
    removeOutput: async (name) => {
      const m = st.monitors.find((x) => x.name === name);
      st.monitors = st.monitors.filter((x) => x !== m);
      // Like Hyprland: a special workspace shown on the removed output shows on another monitor.
      if (m?.special) st.monitors.find((x) => x.focused).special = m.special;
      return "ok";
    },
    monitorRule: async (name, w, hh, x, y) => {
      Object.assign(st.monitors.find((m) => m.name === name), { width: w, height: hh, x, y, scale: 1 });
      return "ok";
    },
    moveWindow: async (a, ws) => {
      const w = find(a);
      w.ws = ws.startsWith("special:") ? -98 : Number(ws);
      w.order = 100 + st.calls.length;
      st.calls.push(["move", a, ws]);
      return "ok";
    },
    fullscreenState: async (a, internal, clientState) => {
      Object.assign(find(a), { fullscreen: internal, fullscreenClient: clientState });
      return "ok";
    },
    setFloating: async (a, on) => ((find(a).floating = on), "ok"),
    placeWindow: async (a, at, size) => (Object.assign(find(a), { at, size }), "ok"),
    swap: async (a, b) => {
      const x = find(a), y = find(b);
      if (x.fullscreen || y.fullscreen) throw new Error("Can't swap fullscreen window");
      [x.order, y.order] = [y.order, x.order];
      return "ok";
    },
    focusWindow: async (a) => ((st.active = a), "ok"),
    focusMonitor: async (name) => (st.monitors.forEach((m) => (m.focused = m.name === name)), "ok"),
    toggleSpecial: async () => {
      const m = st.monitors.find((x) => x.focused);
      m.special = m.special ? null : -98;
      return "ok";
    },
    showSpecial: async (mon) => ((st.monitors.find((m) => m.name === mon).special = -98), "ok"),
    moveWorkspace: rec("moveWorkspace"),
    moveCursor: rec("moveCursor"),
    closeWindow: async (a) => ((st.windows = st.windows.filter((w) => w.address !== a)), "ok"),
    launch: async (cmd) => {
      st.windows.push({ address: "0xb9", class: "tui", title: cmd, ws: -98, order: 0, floating: false, fullscreen: 0, fullscreenClient: 0, stableId: "1009", pid: 0 });
      return "ok";
    },
  };
  const herdr = {
    status: async () => ({ ...st.herdr }),
    do: async (command, args = {}) => {
      if (command === "tab.select") st.herdr.tab = args.id ?? `tb${args.index}`;
      if (command === "layout.switch") st.herdr.layout = args.name;
      if (command === "space.select") st.herdr.space = args.id;
      return { ok: true };
    },
    zoomTo: async (z) => ((st.herdr.zoom = z), z),
  };
  const exec = async (cmd, args) => {
    st.calls.push([cmd, ...args]);
    if (cmd === "systemctl" && args[1] === "is-active") return { code: 0, out: "active\n", err: "" };
    return { code: 0, out: "", err: "" };
  };
  return { h, herdr, exec, st };
}
