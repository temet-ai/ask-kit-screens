// Clips: recording a window (a toplevel capture) or a region with grim frames piped into ffmpeg
// (works on headless outputs, where gpu-screen-recorder finds no display), and measuring a clip afterwards: length,
// size and frame rate, black and frozen stretches, and a contact sheet of frames.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hyprEnv, sleep } from "./hypr.mjs";

/** Record `seconds` of a window (`toplevel`, its stable id) or a region ("x,y WxH") at `fps` into an mp4. */
export async function record({ toplevel, region, seconds, fps, file, during }) {
  const env = { ...process.env, ...hyprEnv() };
  const ff = spawn("ffmpeg", ["-loglevel", "error", "-y", "-use_wallclock_as_timestamps", "1", "-f", "image2pipe", "-c:v", "ppm", "-i", "-",
    "-vf", `fps=${fps},pad=ceil(iw/2)*2:ceil(ih/2)*2`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file], { stdio: ["pipe", "ignore", "pipe"], env });
  let ffErr = "";
  ff.stderr.on("data", (d) => (ffErr += d).slice(-2000));
  ff.stdin.on("error", () => {});
  const grab = () => new Promise((resolve) => {
    const args = ["-t", "ppm", ...(toplevel ? ["-T", String(toplevel)] : ["-g", region]), "-"];
    const g = spawn("grim", args, { stdio: ["ignore", "pipe", "pipe"], env });
    const chunks = [];
    g.stdout.on("data", (d) => chunks.push(d));
    g.on("close", (code) => resolve(code === 0 ? Buffer.concat(chunks) : null));
    g.on("error", () => resolve(null));
  });
  const start = Date.now();
  const end = start + seconds * 1000;
  let frames = 0, missed = 0;
  const steps = during ? during(start) : null;
  while (Date.now() < end) {
    const t = Date.now();
    const buf = await grab();
    if (buf) {
      frames++;
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
    } else missed++;
    const wait = start + frames * (1000 / fps) - Date.now();
    if (wait > 0) await sleep(wait);
    else if (Date.now() - t > 2000) break;
  }
  if (steps) await steps.catch(() => {});
  ff.stdin.end();
  const code = await new Promise((r) => ff.on("close", r));
  if (code !== 0 || !fs.existsSync(file)) throw new Error(`ffmpeg could not write the clip: ${ffErr.trim().slice(0, 300)}`);
  const took = (Date.now() - start) / 1000;
  return { file, frames, missed, seconds: Math.round(took * 10) / 10, capturedFps: Math.round((frames / took) * 10) / 10 };
}

const run = (cmd, args, timeoutMs = 120_000) => new Promise((resolve) => {
  const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  c.stdout.on("data", (d) => (out += d));
  c.stderr.on("data", (d) => (err += d));
  const t = setTimeout(() => c.kill("SIGKILL"), timeoutMs);
  c.on("close", (code) => (clearTimeout(t), resolve({ code, out, err })));
  c.on("error", (e) => (clearTimeout(t), resolve({ code: 127, out: "", err: String(e.message) })));
});

/** Length, size, frame rate, and the black and frozen stretches ffmpeg finds in a clip. */
export async function measureClip(file, { blackMin = 0.3, freezeMin = 2 } = {}) {
  const p = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,nb_frames:format=duration", "-of", "json", file]);
  if (p.code !== 0) throw new Error(`ffprobe could not read ${file}: ${p.err.trim().slice(0, 200)}`);
  const j = JSON.parse(p.out);
  const s = j.streams?.[0] ?? {};
  const [n, d] = String(s.avg_frame_rate ?? "0/1").split("/").map(Number);
  const info = { file, width: s.width, height: s.height, fps: d ? Math.round((n / d) * 100) / 100 : null, frames: Number(s.nb_frames) || null, duration: Math.round(Number(j.format?.duration ?? 0) * 100) / 100 };
  const f = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vf", `blackdetect=d=${blackMin}:pix_th=0.10,freezedetect=n=-60dB:d=${freezeMin}`, "-an", "-f", "null", "-"]);
  info.black = parseIntervals(f.err, "black");
  info.frozen = parseIntervals(f.err, "freeze");
  info.problems = [];
  const to = (x) => (x.end == null ? "the end" : `${x.end}s`);
  for (const b of info.black) info.problems.push(`black from ${b.start}s to ${to(b)}`);
  for (const z of info.frozen) info.problems.push(`nothing changes from ${z.start}s to ${to(z)}`);
  return info;
}

/** blackdetect and freezedetect lines from ffmpeg's log as [{start, end, duration}]. */
export function parseIntervals(log, kind) {
  const out = [];
  if (kind === "black") {
    for (const m of String(log).matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)) out.push({ start: +m[1], end: +m[2], duration: +m[3] });
  } else {
    let cur = null;
    for (const m of String(log).matchAll(/lavfi\.freezedetect\.freeze_(start|duration|end): ([\d.]+)/g)) {
      if (m[1] === "start") out.push((cur = { start: +m[2], end: null, duration: null }));
      else if (cur && m[1] === "duration") cur.duration = +m[2];
      else if (cur && m[1] === "end") cur.end = +m[2];
    }
  }
  return out;
}

/** Frames of a clip at even times, as PNGs in `dir`. */
export async function frames(file, dir, count, duration) {
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  for (let i = 0; i < count; i++) {
    const t = Math.max(0, Math.min(duration - 0.05, ((i + 0.5) * duration) / count));
    const png = path.join(dir, `frame-${String(i + 1).padStart(2, "0")}.png`);
    const r = await run("ffmpeg", ["-loglevel", "error", "-y", "-ss", t.toFixed(2), "-i", file, "-frames:v", "1", png]);
    if (r.code === 0) out.push({ t: Math.round(t * 100) / 100, file: png });
  }
  return out;
}
