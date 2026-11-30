export const meta = {
  purpose: "Needs act. A frame of one window at an exact size on a temporary headless output (a preview image, a cover); windows, workspaces, monitors, services, zoom and herdr-app's view put back afterwards.",
  params: { size: "WxH, even numbers (1200x630 for a social card)", window: "address, class or part of a title", launch: "or a command to open there and close after", zoom: "herdr-app zoom during the capture", herdr: '[{ command: "tab.select", index: 2 }]', terminal: "the address of a terminal the request named" },
  returns: "a job: when done { file, stage, checks, restore: { ok, diffs, errors } }; when still running { job, next }",
  example: 'await scripts.run("stage", { window: "herdr-app", size: "1200x630" })',
};

export default async function ({ screens }, p = {}) {
  if (typeof p.herdr === "string") p.herdr = JSON.parse(p.herdr);
  return screens.stage(p);
}
