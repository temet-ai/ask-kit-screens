export const meta = {
  purpose: "A vision model (Claude Haiku by default, through the claude CLI) looks at frames with a question; with taste: true it also names the taste file's visual verdicts a frame runs into. For what measures cannot answer.",
  params: { files: "a path or a list of paths", question: "what to look for", taste: "true when the request asks what the taste file would say", model: "haiku (the default), sonnet, opus or a claude-... model id" },
  returns: "a job: when done { answer, files, taste, model, seconds, costUsd }",
  example: 'await scripts.run("look", { files: ["/path/frame.png"], question: "Is the md-view pane readable at this size?" })',
};

export default async function ({ screens }, { files, ...o } = {}) {
  return screens.look(files, o);
}
