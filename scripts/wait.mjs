export const meta = {
  purpose: "Is a job (a staged still, a clip, a look) done? Waits up to `seconds` (at most 55), then returns its result, its error and restore, or how long it has run.",
  params: { job: "the job id (scr-...)", seconds: "default 50" },
  returns: "the job's result fields when done; error and restore when failed; runningFor and next when running",
  example: 'await scripts.run("wait", { job: "scr-mx2sp2hd-6759" })',
};

export default async function ({ screens }, { job, id, seconds = 50 } = {}) {
  if (!(job ?? id)) return { error: "name the job: job=scr-...", status: await screens.status() };
  return screens.wait(job ?? id, Number(seconds));
}
