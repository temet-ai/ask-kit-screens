/** Measured checks on one frame (lib/checks.py). `problems` lists each failed check in words. */
interface FrameChecks {
  width: number; height: number;
  problems: string[];
  black: boolean; blank: boolean;
  colours: { hex: string; share: number }[];            // main colours, largest first
  colourBlind?: { kind: "deuteranopia" | "protanopia"; colours: [string, string]; deltaE: number; deltaESimulated: number }[];
  // with ocr (check() does OCR by default; shot/stage do not):
  text?: { text: string; box: [number, number, number, number] }[];        // lines read, top to bottom (emails and tokens masked)
  clippedAtEdge?: { text: string; box: number[] }[];   // words touching the frame edge
  cutShort?: { text: string; box: number[] }[];        // lines ending in an ellipsis
  lowContrast?: { text: string; box: number[]; ratio: number; needs: number; text_colour: string; background: string }[];
  missing?: string[];                                    // expected text not found
}

interface Restore { ok: boolean; diffs: string[]; errors: string[]; recovered?: boolean }

interface Stage {
  output: "SCREENS-STAGE"; size: string;
  window: { address: string; class: string; stableId: string };
  filled: boolean; windowSize: [number, number]; settled?: boolean;
}

/** A staged still, a clip or a look runs as a job. Done: its result fields; failed: error and restore; running: next. */
interface Job { job: string; kind: "still" | "clip" | "look"; status: "queued" | "running" | "done" | "failed"; error?: string; restore?: Restore; runningFor?: number; next?: string }

interface StageOptions {
  /** WIDTHxHEIGHT in pixels, even numbers, 320x240 to 7680x4320. Default for covers: ask the caller; 1200x630 is a social card. */
  size: string;
  /** The window: address (0x...), exact class, or a part of class or title (must match one window). */
  window?: string;
  /** Or a command to open on the stage, closed afterwards. A TUI runs in a terminal: "alacritty -e btop". */
  launch?: string;
  /** herdr-app only: its zoom during the capture (0.5 to 3, steps of 0.1), put back afterwards. */
  zoom?: number;
  /** herdr-app only: commands before the capture, put back afterwards. Only space.select, tab.select, layout.switch, app.zoom_in, app.zoom_out, app.zoom_reset. [{ command: "tab.select", index: 2 }] */
  herdr?: { command: string; [arg: string]: unknown }[];
  /** A terminal window is staged only when the request named it: its address here. */
  terminal?: string;
  /** ms to wait after the window is placed before the frame (default 1000); then it waits for two identical frames. */
  settle?: number;
  name?: string; out?: string;
  /** seconds to wait for the job in this call (default 45, at most 55); longer goes on with screens.wait(job). */
  wait?: number;
}

declare const screens: {
  /** Windows open now: class, address, workspace, monitor, size, onScreen, terminal, refused (why it is never captured). Titles masked. */
  windows(filter?: string): Promise<{ address: string; class: string; title: string; workspace: string; monitor: string | null; at: number[]; size: number[]; floating: boolean; onScreen: boolean; terminal: boolean; refused: string | null }[]>;

  /**
   * A frame of what is there now, changing nothing (a read). window: the window's own surface at its
   * current size, on screen or not, with nothing drawn over it. layer: a layer-shell surface by
   * namespace (a Quickshell or bar panel), as on screen. region: "x,y WxH" in layout pixels.
   * Runs the quick checks (size against `size` if given, blank, black, colours, colour blindness).
   */
  shot(o: { window?: string; layer?: string; region?: string; terminal?: string; size?: string; name?: string; out?: string }): Promise<{ file: string; of: object; checks: FrameChecks; recovered?: Restore }>;

  /** Needs act. A frame of one window at exactly `size` on a temporary headless output; everything put back; restore says how that went. */
  stage(o: StageOptions): Promise<Job & { file?: string; stage?: Stage; checks?: FrameChecks; restore?: Restore }>;

  /**
   * A clip (mp4). With `size` (and window or launch) the window is staged (needs act), and `steps`
   * may run herdr-app commands at given seconds: [{ at: 2, command: "tab.select", index: 2 }].
   * With only `window` or `region` it records what is there and changes nothing.
   * seconds 1..60 (default 8), fps 2..30 (default 15). Returns the clip's measures, 6 frames and a contact sheet.
   */
  record(o: Partial<StageOptions> & { region?: string; seconds?: number; fps?: number; steps?: { at: number; command: string; [arg: string]: unknown }[] }): Promise<Job & { file?: string; sheet?: string; frames?: string[]; clip?: ClipInfo; recorded?: { frames: number; missed: number; seconds: number; capturedFps: number }; stage?: Stage; restore?: Restore | null }>;

  /**
   * The measured checks on a PNG (with OCR unless ocr: false; sparse: true for scattered UI labels),
   * or on a clip (length, size, fps, black and frozen stretches, 6 frames each checked, a contact sheet).
   * size: "WxH" it must be; expect: text that must be there (a string or a list).
   */
  check(file: string, o?: { size?: string; expect?: string | string[]; ocr?: boolean; sparse?: boolean; frames?: number }): Promise<FrameChecks | ClipInfo>;

  /** A vision model (Claude Haiku unless model or LOOK_MODEL says otherwise, through the claude CLI on the subscription) looks at frames with a question; with taste: true it also names the verdicts from the taste file's Visual work section that a frame runs into. A job; typically 10-30 s. */
  look(files: string | string[], o?: { question?: string; taste?: boolean; model?: "haiku" | "sonnet" | "opus" | string; wait?: number }): Promise<Job & { files?: string[]; taste?: string | null; answer?: string; model?: string; seconds?: number; costUsd?: number | null }>;

  /** A job's state, waiting up to `seconds` (at most 55) while it runs. */
  wait(job: string, seconds?: number): Promise<Job & Record<string, unknown>>;

  /** Is a stage up now, and how the last one was put back (its diffs and errors). */
  status(): Promise<{ stageUp: boolean; stage: object | null; lastStage: { started: string; finished: string; restored: Restore } | null }>;

  /** Needs act. Put back a stage that was left behind. Every call does this first anyway. */
  restore(): Promise<Restore | { nothingLeft: true; last: Restore | null }>;

  /** The latest captures (newest first) from the shots folder's index.jsonl: file, kind, app, size, staged, problems, sheet. */
  recent(o?: { limit?: number }): object[];
};

interface ClipInfo {
  file: string; width: number; height: number; fps: number | null; frames: number | null; duration: number;
  black: { start: number; end: number | null; duration: number | null }[];
  frozen: { start: number; end: number | null; duration: number | null }[];
  problems: string[]; sheet?: string;
}
