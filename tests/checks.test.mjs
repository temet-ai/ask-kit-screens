import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkFrame } from "../lib/work.mjs";
import { measureClip, parseIntervals } from "../lib/clip.mjs";
import { denied, isTerminal, mask, overlap } from "../lib/guard.mjs";
import { makeScreens } from "../screens.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "screens-checks-"));
// Synthetic frames, drawn here: nothing from a real screen.
const draw = (name, code) => {
  const f = path.join(dir, name);
  execFileSync("python3", ["-I", "-c", `from PIL import Image, ImageDraw, ImageFont\nf=${JSON.stringify(f)}\n${code}`]);
  return f;
};
const font = "ImageFont.load_default(size=40)";

test("a black frame and a one-colour frame are named", async () => {
  const black = await checkFrame(draw("black.png", "Image.new('RGB',(640,360),(2,2,2)).save(f)"));
  assert.equal(black.black, true);
  assert.ok(black.problems.some((p) => /black/.test(p)));
  const blank = await checkFrame(draw("blank.png", "Image.new('RGB',(640,360),(240,236,220)).save(f)"));
  assert.equal(blank.blank, true);
  assert.equal(blank.black, false);
  assert.ok(blank.problems.some((p) => /blank/.test(p)));
});

test("a frame at the wrong size is named", async () => {
  const c = await checkFrame(draw("size.png", "Image.new('RGB',(1568,882),(30,60,90)).save(f)"), { size: "1920x1080" });
  assert.equal(c.sizeOk, false);
  assert.ok(c.problems.includes("size is 1568x882, not 1920x1080"));
});

test("OCR finds expected text, text cut at the edge, an ellipsis and low contrast", async () => {
  const f = draw("text.png", `im=Image.new('RGB',(1000,400),(20,24,28)); d=ImageDraw.Draw(im); fo=${font}
d.text((40,40),'Unseen University',fill=(235,235,235),font=fo)
d.text((40,130),'Library hours are posted...',fill=(235,235,235),font=fo)
d.text((40,220),'Quiet please',fill=(52,56,60),font=fo)
d.text((900,330),'Morpork',fill=(235,235,235),font=fo)
im.save(f)`);
  const c = await checkFrame(f, { ocr: true, expect: ["Unseen University", "Hex is thinking"] });
  assert.deepEqual(c.missing, ["Hex is thinking"]);
  assert.ok(c.cutShort.some((l) => /Library hours/.test(l.text)), JSON.stringify(c.cutShort));
  assert.ok(c.clippedAtEdge.some((w) => /^Morp/.test(w.text)), JSON.stringify(c.clippedAtEdge));
  assert.ok(c.lowContrast.some((l) => /Quiet/.test(l.text) && l.ratio < 4.5), JSON.stringify(c.lowContrast));
  assert.ok(!c.lowContrast.some((l) => /Unseen/.test(l.text)));
});

test("red and green that colour blindness merges are named", async () => {
  const c = await checkFrame(draw("rg.png", "im=Image.new('RGB',(400,200),(200,60,40)); ImageDraw.Draw(im).rectangle([200,0,400,200],fill=(90,150,40)); im.save(f)"));
  assert.ok(c.colourBlind.length > 0, JSON.stringify(c.colours));
  const ok = await checkFrame(draw("bo.png", "im=Image.new('RGB',(400,200),(30,90,200)); ImageDraw.Draw(im).rectangle([200,0,400,200],fill=(240,150,30)); im.save(f)"));
  assert.equal(ok.colourBlind.length, 0);
});

test("a clip's black start and frozen stretch are measured", async () => {
  const f = path.join(dir, "clip.mp4");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=320x240:d=1:r=10", "-f", "lavfi", "-i", "testsrc=s=320x240:d=1:r=10", "-f", "lavfi", "-i", "color=c=0x334455:s=320x240:d=3:r=10",
    "-filter_complex", "[0][1][2]concat=n=3:v=1:a=0", "-pix_fmt", "yuv420p", f]);
  const c = await measureClip(f);
  assert.equal(c.width, 320);
  assert.ok(Math.abs(c.duration - 5) < 0.3, String(c.duration));
  assert.ok(c.black.length >= 1 && c.black[0].start === 0, JSON.stringify(c.black));
  assert.ok(c.frozen.some((z) => z.start >= 1.5), JSON.stringify(c.frozen));
});

test("ffmpeg's blackdetect and freezedetect lines are read", () => {
  const log = "[blackdetect @ 0x1] black_start:0 black_end:1.2 black_duration:1.2\n[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 2.5\n[freezedetect @ 0x2] lavfi.freezedetect.freeze_duration: 3\n[freezedetect @ 0x2] lavfi.freezedetect.freeze_end: 5.5\n";
  assert.deepEqual(parseIntervals(log, "black"), [{ start: 0, end: 1.2, duration: 1.2 }]);
  assert.deepEqual(parseIntervals(log, "freeze"), [{ start: 2.5, end: 5.5, duration: 3 }]);
});

test("refused windows, terminals and masking", () => {
  assert.match(denied({ class: "org.keepassxc.KeePassXC", title: "Vault" }), /password manager/);
  assert.match(denied({ class: "firefox", title: "Sign in to Ankh-Morpork Bank" }), /login/);
  assert.equal(denied({ class: "herdr-app", title: "Herdr" }), null);
  assert.equal(isTerminal({ class: "Alacritty" }), true);
  assert.equal(mask("mail vetinari@example.com key sk-abcdefghijklmnopqrstu"), "mail [email] key [token]");
  assert.equal(overlap([0, 0, 10, 10], [5, 5, 10, 10]), true);
  assert.equal(overlap([0, 0, 10, 10], [10, 0, 10, 10]), false);
});

test("changing calls refuse without act, and a refused or unnamed terminal window is not captured", async () => {
  const clients = [
    { address: "0x1", class: "keepassxc", title: "Vault", workspace: { id: 1 }, at: [0, 0], size: [800, 600], stableId: "1" },
    { address: "0x2", class: "Alacritty", title: "Rincewind", workspace: { id: 1 }, at: [800, 0], size: [800, 600], stableId: "2" },
  ];
  const exec = async (cmd, args) => {
    if (cmd === "hyprctl" && args.includes("clients")) return { code: 0, out: JSON.stringify(clients), err: "" };
    if (cmd === "hyprctl" && args.includes("monitors")) return { code: 0, out: JSON.stringify([{ id: 1, name: "ANKH-1", activeWorkspace: { id: 1 } }]), err: "" };
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
  process.env.XDG_STATE_HOME = dir;
  const s = makeScreens({ settings: { SHOTS_DIR: dir }, exec });
  await assert.rejects(s.stage({ window: "0x2", size: "800x600" }), /not in this ask/);
  await assert.rejects(s.record({ window: "0x2", size: "800x600" }), /not in this ask/);
  await assert.rejects(s.restore(), /not in this ask/);
  await assert.rejects(s.shot({ window: "keepassxc" }), /refused: its class/);
  await assert.rejects(s.shot({ window: "Alacritty" }), /terminal/);
  await assert.rejects(s.shot({ region: "0,0 100x100" }), /would include keepassxc/);
  await assert.rejects(s.shot({}), /window, a layer or a region/);
});
