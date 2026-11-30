export const meta = {
  purpose: "A frame of a window, layer or region as it is now, changing nothing; with the quick checks (size, blank, black, colours).",
  params: { window: "address, class or part of a title", layer: "a layer-shell namespace (a Quickshell panel)", region: '"x,y WxH"', size: "WxH the frame must be", terminal: "the address of a terminal the request named", name: "file name stem" },
  returns: "{ file, of, checks: { width, height, problems, ... } }",
  example: 'await scripts.run("shot", { window: "herdr-app" })',
};

export default async function ({ screens }, p = {}) {
  return screens.shot(p);
}
