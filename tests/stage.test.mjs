import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffSnapshots, snapshot } from "../lib/hypr.mjs";
import { parseSize, pickWindow, recover, restore, withStage, writeJson } from "../lib/stage.mjs";
import { fakeDesktop } from "./fake-hypr.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "screens-test-"));

test("parseSize takes WxH within an output's limits and refuses the rest", () => {
  assert.deepEqual(parseSize("1200x630"), { w: 1200, h: 630 });
  assert.deepEqual(parseSize(" 1600 x 1000 "), { w: 1600, h: 1000 });
  assert.throws(() => parseSize("1200"), /WIDTHxHEIGHT/);
  assert.throws(() => parseSize("100x100"), /between/);
  assert.throws(() => parseSize("1201x630"), /even/);
});

test("pickWindow finds one window by address, class or title, and refuses two", () => {
  const cs = [{ address: "0x1", class: "herdr-app", title: "Herdr" }, { address: "0x2", class: "foot", title: "Ankh" }, { address: "0x3", class: "foot", title: "Morpork" }];
  assert.equal(pickWindow(cs, "0x2").class, "foot");
  assert.equal(pickWindow(cs, "herdr-app").address, "0x1");
  assert.equal(pickWindow(cs, "morpork").address, "0x3");
  assert.throws(() => pickWindow(cs, "foot"), /2 windows match/);
  assert.throws(() => pickWindow(cs, "luggage"), /no window matches/);
});

test("a stage puts the window back in its place in the tiling, and removes the output and the special workspace", async () => {
  const d = fakeDesktop();
  const dir = tmp();
  const journalPath = path.join(dir, "stage.json");
  const before = await snapshot(d.h);
  let seen;
  const out = await withStage(
    { size: "1200x630", window: "herdr-app", holdServices: ["hyprmoncfgd.service"], zoom: 1.4, herdr: [{ command: "tab.select", index: 3 }] },
    { ...d, journalPath, capture: async (stage) => ((seen = stage), "captured") },
  );
  assert.equal(out.result, "captured");
  assert.equal(seen.filled, true);
  assert.equal(seen.size, "1200x630");
  assert.deepEqual(seen.window, { address: "0xa1", class: "herdr-app", stableId: "1001" });
  assert.deepEqual(out.restore, { ok: true, diffs: [], errors: [] });
  assert.deepEqual(diffSnapshots(before, await snapshot(d.h)), []);
  assert.equal(d.st.herdr.tab, "tb1", "herdr-app's tab is put back");
  assert.equal(d.st.monitors.length, 1);
  assert.equal(d.st.monitors[0].special, null, "the empty special workspace is not left showing");
  assert.ok(d.st.calls.some((c) => c[0] === "systemctl" && c[2] === "stop"));
  assert.ok(d.st.calls.some((c) => c[0] === "systemctl" && c[2] === "start"));
  assert.ok(!fs.existsSync(journalPath), "the journal is gone after a clean restore");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "last-stage.json"), "utf8")).restored.ok, true);
});

test("a capture that fails still restores, and the error carries the restore", async () => {
  const d = fakeDesktop();
  const journalPath = path.join(tmp(), "stage.json");
  const before = await snapshot(d.h);
  await assert.rejects(
    withStage({ size: "800x600", window: "librarian" }, { ...d, journalPath, capture: async () => { throw new Error("the Luggage ate the frame"); } }),
    (e) => /Luggage/.test(e.message) && e.restore?.ok === true,
  );
  assert.deepEqual(diffSnapshots(before, await snapshot(d.h)), []);
  const lib = d.st.windows.find((w) => w.address === "0xa3");
  assert.deepEqual([lib.at, lib.size, lib.floating], [[100, 100], [600, 400], true], "a floating window goes back to its place and size");
});

test("files a monitor daemon rewrote are written back", async () => {
  const d = fakeDesktop();
  const dir = tmp();
  const f = path.join(dir, "monitors.lua");
  fs.writeFileSync(f, "-- Discworld monitors\n");
  await withStage({ size: "800x600", window: "luggage", restoreFiles: [f] }, { ...d, journalPath: path.join(dir, "stage.json"), capture: async () => fs.writeFileSync(f, "-- rewritten by a daemon\n") });
  assert.equal(fs.readFileSync(f, "utf8"), "-- Discworld monitors\n");
});

test("a launched program is closed afterwards", async () => {
  const d = fakeDesktop();
  const out = await withStage({ size: "1000x700", launch: "alacritty -e btop" }, { ...d, journalPath: path.join(tmp(), "stage.json"), capture: async (s) => s.window.address });
  assert.equal(out.result, "0xb9");
  assert.ok(!d.st.windows.some((w) => w.address === "0xb9"));
  assert.equal(out.restore.ok, true);
});

test("a journal left by a runner that died is restored by the next call", async () => {
  const d = fakeDesktop();
  const dir = tmp();
  const journalPath = path.join(dir, "stage.json");
  const before = await snapshot(d.h);
  // What a runner killed halfway leaves: the output made, the window moved onto it.
  await d.h.createOutput("SCREENS-STAGE");
  await d.h.monitorRule("SCREENS-STAGE", 800, 600, 3000, 0);
  await d.h.moveWindow("0xa1", "special:screens-stage");
  await d.h.showSpecial("SCREENS-STAGE");
  await d.h.fullscreenState("0xa1", 2, 0);
  const w = before.windows.find((x) => x.address === "0xa1");
  const peers = before.windows.filter((x) => x.workspace === w.workspace && !x.floating && x.address !== w.address).map((x) => ({ address: x.address, at: x.at }));
  writeJson(journalPath, { pid: 999999999, started: "2026-01-01T00:00:00Z", output: "SCREENS-STAGE", before, steps: [{ kind: "view", active: before.active }, { kind: "output", name: "SCREENS-STAGE" }, { kind: "special" }, { kind: "window", ...w, peers }] });
  const r = await recover(journalPath, { ...d, journalPath });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.recovered, true);
  assert.deepEqual(diffSnapshots(before, await snapshot(d.h)), []);
  assert.ok(!fs.existsSync(journalPath));
});

test("restore tries every step even when one fails", async () => {
  const d = fakeDesktop();
  d.h.setZoom = async () => { throw new Error("no zoom here"); };
  d.st.zoom = 2;
  const errors = await restore({ steps: [{ kind: "service", unit: "rincewind.service" }, { kind: "zoom", value: 1 }] }, { ...d });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /zoom: no zoom here/);
  assert.ok(d.st.calls.some((c) => c[0] === "systemctl" && c[2] === "start" && c[3] === "rincewind.service"));
});

test("diffSnapshots names what is still different, and leaves out the stage output", () => {
  const base = {
    monitors: [{ name: "ANKH-1", width: 1920, height: 1080, scale: 1, x: 0, y: 0, disabled: false, workspace: "home", special: null }],
    workspaces: [{ id: 1, name: "home", monitor: "ANKH-1" }],
    windows: [{ address: "0x1", class: "herdr-app", workspace: "home", at: [0, 0], size: [1920, 1008], floating: false, fullscreen: 1 }],
    active: "0x1",
    zoom: 1,
  };
  const after = structuredClone(base);
  after.monitors.push({ name: "SCREENS-STAGE", width: 800, height: 600, scale: 1, x: 3000, y: 0, workspace: "11", special: null });
  after.monitors[0].special = "special:screens-stage";
  after.windows[0].fullscreen = 0;
  after.workspaces.push({ id: -98, name: "special:screens-stage", monitor: "ANKH-1" });
  const diffs = diffSnapshots(base, after, { ignoreOutputs: ["SCREENS-STAGE"] });
  assert.ok(diffs.some((x) => /special was null, now special:screens-stage/.test(x)));
  assert.ok(diffs.some((x) => /fullscreen was 1, now 0/.test(x)));
  assert.ok(diffs.some((x) => /workspace special:screens-stage on ANKH-1 was not there before/.test(x)));
  assert.ok(diffs.some((x) => /stage output SCREENS-STAGE is still there/.test(x)));
});
