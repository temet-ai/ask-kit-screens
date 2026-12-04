import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { look, lookModel, visualVerdicts } from "../lib/work.mjs";

// A fake claude CLI on PATH that records its arguments and answers like `claude -p --output-format json`.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "screens-look-"));
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
const argsFile = path.join(tmp, "args.json");
fs.writeFileSync(path.join(bin, "claude"), `#!/usr/bin/env node
require("node:fs").writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({ result: "The Watch House board shows three columns.", total_cost_usd: 0.002, is_error: false }));
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const frame = path.join(tmp, "frames", "watch-house.png");
fs.mkdirSync(path.dirname(frame));
fs.writeFileSync(frame, "not really a png");
const taste = path.join(tmp, "taste", "vimes.md");
fs.mkdirSync(path.dirname(taste));
fs.writeFileSync(taste, "# Sam Vimes\n\n## Writing\n- No adverbs in reports to the Patrician.\n\n## Visual work\n\n### What he rejects\n- No teal on the Watch House board. 2026-11-02\n\n## Failures\n- Say what broke.\n");
const lastArgs = () => JSON.parse(fs.readFileSync(argsFile, "utf8"));
const flag = (args, name) => args[args.indexOf(name) + 1];

test("look runs on haiku by default with a lean claude call", async () => {
  const r = await look({ files: [frame], question: "Which columns does the board show?" }, { TASTE_FILE: taste });
  const args = lastArgs();
  assert.equal(flag(args, "--model"), "haiku");
  assert.equal(r.model, "haiku (claude CLI)");
  assert.equal(r.answer, "The Watch House board shows three columns.");
  assert.equal(r.costUsd, 0.002);
  assert.equal(flag(args, "--tools"), "Read");
  assert.equal(flag(args, "--mcp-config"), '{"mcpServers":{}}');
  assert.equal(flag(args, "--setting-sources"), "");
  for (const f of ["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--system-prompt"]) assert.ok(args.includes(f), f);
  assert.deepEqual(args.filter((_, i) => args[i - 1] === "--add-dir"), [path.dirname(frame)]);
  assert.match(flag(args, "-p"), /Which columns does the board show\?/);
  assert.doesNotMatch(flag(args, "-p"), /teal|verdict/, "no taste unless asked");
  assert.equal(r.taste, null);
});

test("LOOK_MODEL and a call's own model choose the model; taste: true adds only the Visual work section", async () => {
  const t = await look({ files: frame, taste: true }, { LOOK_MODEL: "sonnet", TASTE_FILE: taste });
  let args = lastArgs();
  assert.equal(flag(args, "--model"), "sonnet");
  assert.equal(t.taste, taste);
  assert.match(flag(args, "-p"), /No teal on the Watch House board\. 2026-11-02/);
  assert.doesNotMatch(flag(args, "-p"), /adverbs|Say what broke/, "only the Visual work section");
  assert.deepEqual(args.filter((_, i) => args[i - 1] === "--add-dir"), [path.dirname(frame)], "the taste file is in the prompt, not read by the model");
  const r = await look({ files: frame, model: "opus", taste: false }, { LOOK_MODEL: "sonnet" });
  args = lastArgs();
  assert.equal(flag(args, "--model"), "opus");
  assert.equal(r.model, "opus (claude CLI)");
});

test("visualVerdicts keeps the Visual work section with its subsections, or the whole file without one", () => {
  const v = visualVerdicts(fs.readFileSync(taste, "utf8"));
  assert.match(v, /^## Visual work/);
  assert.match(v, /### What he rejects/);
  assert.doesNotMatch(v, /Failures|adverbs/);
  assert.equal(visualVerdicts("- No teal.\n"), "- No teal.");
});

test("lookModel takes Claude model names and ids and refuses anything else", () => {
  assert.equal(lookModel(), "haiku");
  assert.equal(lookModel({ model: "claude-haiku-4-5" }), "claude-haiku-4-5");
  assert.equal(lookModel({}, { LOOK_MODEL: " sonnet " }), "sonnet");
  assert.throws(() => lookModel({ model: "gpt-5" }), /haiku, sonnet, opus/);
  assert.throws(() => lookModel({ model: "haiku; rm -rf /" }), /haiku, sonnet, opus/);
});
