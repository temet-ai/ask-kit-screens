export const meta = {
  purpose: "A vision model (Claude Haiku by default, through the claude CLI) looks at frames with a question, and names the taste file's verdicts a frame runs into. For what measures cannot answer.",
  params: { files: "a path or a list of paths", question: "what to look for", taste: "false to leave the taste file out", model: "haiku (the default), sonnet, opus or a claude-... model id" },
  returns: "a job: when done { answer, files, taste, model, seconds, costUsd }",
  example: 'await scripts.run("look", { files: ["/path/frame.png"], question: "Is the md-view pane readable at this size?" })',
};

export default async function ({ screens }, { files, ...o } = {}) {
  return screens.look(files, o);
}
