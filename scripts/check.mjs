export const meta = {
  purpose: "Measured checks on a frame (size, blank, black, text cut at the edge or by an ellipsis, low contrast, expected text, colours red-green colour blindness merges) or a clip (length, fps, black and frozen stretches, frames checked, contact sheet).",
  params: { file: "the PNG or mp4", size: "WxH it must be", expect: "text that must appear (a string or a list)", ocr: "false to skip OCR", sparse: "true for scattered UI labels" },
  returns: "{ width, height, problems, text, clippedAtEdge, cutShort, lowContrast, missing, colourBlind } or a clip's { duration, fps, black, frozen, problems, frames, sheet }",
  example: 'await scripts.run("check", { file: "~/Pictures/screens/2026-01-01/herdr-app-101500.png", size: "1200x630", expect: ["Spaces"] })',
};

export default async function ({ screens }, { file, ...o } = {}) {
  if (!file) return { error: "name the file: file=<path to a png or mp4>", recent: screens.recent({ limit: 5 }) };
  return screens.check(file, o);
}
