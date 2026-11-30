export const meta = {
  purpose: "A short clip (mp4) with its measures, 6 frames and a contact sheet. With size it stages the window (needs act, put back after); with only window or region it records what is there.",
  params: { window: "address, class or part of a title", region: '"x,y WxH"', size: "WxH to stage at (needs act)", launch: "a command to open on the stage", seconds: "1-60, default 8", fps: "2-30, default 15", steps: 'herdr-app commands at seconds: [{ at: 2, command: "tab.select", index: 2 }]' },
  returns: "a job: when done { file, sheet, frames, clip: { duration, fps, black, frozen, problems }, recorded, restore }",
  example: 'await scripts.run("record", { window: "herdr-app", size: "1600x1000", seconds: 6 })',
};

export default async function ({ screens }, p = {}) {
  if (typeof p.steps === "string") p.steps = JSON.parse(p.steps);
  return screens.record(p);
}
