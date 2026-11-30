# Recipe: screens kit

## What it answers

The kit captures running native apps on Hyprland (any window, Quickshell or bar layers, a region)
as frames and short clips, as they are or at an exact size on a temporary headless output. It
checks frames and clips with measurements, and has a vision model look when a measurement cannot
answer. Web pages are the browser kit's job. Reading text off the live desktop and driving windows
is the desktop kit's job.

## What it needs

- Linux, Hyprland 0.56+ with the Lua config, `hyprctl`.
- `grim` 1.5+, for `-T <stableId>`, the capture of one window.
- `ffmpeg` and `ffprobe`.
- `python3` with Pillow and numpy.
- `tesseract`.
- Optional: the `claude` CLI, for `look`; `herdr-app`, for staging herdr-app with zoom or commands.
- No API keys.

## What it reads and runs

- Reads Hyprland state through `hyprctl -j`, and window pixels through `grim`.
- Writes PNG and MP4 files under `SHOTS_DIR`. Keeps its state, jobs and journal in
  `$XDG_STATE_HOME/ask-kit-screens`.
- With `act`, a stage:
  - runs `systemctl --user stop/start` on `HOLD_SERVICES`;
  - creates and removes the output with `hyprctl output create/remove headless`;
  - sets the output's mode with `hyprctl eval 'hl.monitor{...}'`;
  - moves, fullscreens, swaps and focuses windows with `hyprctl dispatch 'hl.dsp...'`;
  - runs `herdr-app do` for herdr-app.
- `look` runs `claude -p` with Sonnet and the `Read` tool only, on the frames and the taste file.

## Rebuild it from an empty folder

1. Write `ask-kit.toml`:
   - one `module` source named `screens` (`screens.mjs` and `api.d.ts`);
   - `platforms = ["linux"]` and the programs in `requires`;
   - `acts` naming `screens.stage` and `screens.restore`, with the staged `record` described in
     words so the module holds it back itself.

2. Write `lib/hypr.mjs`:
   - find the live Hyprland instance from the pid in `hyprland.lock`, because a signature in the
     environment can be stale;
   - take a snapshot of monitors (with their special workspace), workspaces, windows (workspace,
     at, size, floating, fullscreen, stableId), focus, zoom and cursor;
   - compare two snapshots and name every difference.

3. Write `lib/stage.mjs`. Before each change, append the step that undoes it to a journal file;
   restore undoes the steps newest first, each one even when another fails. The stage works in
   this order:
   1. Stop the services and keep the files.
   2. Create the output, set its mode with scale 1, and check the size. A new headless output can
      come up scaled (1568x882 for 1920x1080).
   3. Move the window to `special:screens-stage`. Use a special workspace, because config scripts
      often move windows off numbered workspaces outside their range.
   4. Show it on the output with `monitor:set_special_workspace`.
   5. Set `fullscreen_state` to internal 2 and client 0, and check the window fills the output.
   6. Capture.

   To put a window back:
   1. Clear its fullscreen state first, because a maximized window cannot be swapped.
   2. Move it back.
   3. Swap it with its neighbour until the tiled windows are in their old order. Moving back
      appends the window at the end.
   4. Set its fullscreen state again.
   5. Hide the special workspace wherever it shows, also after the output is removed, because it
      follows the removed output to another monitor and stays visible there.
   6. Refocus the window that had focus, which also scrolls a scrolling layout back.

4. Write `runner.mjs`. It runs staged captures, clips and looks as detached jobs, because a cell in
   an ask stops at 60 s:
   - it restores in a `finally` block and on SIGTERM, SIGINT and SIGHUP;
   - it starts `runner.mjs watch`, which outlives the runner and restores a journal the runner
     left;
   - every module call also restores a journal whose runner is dead.

5. Write `lib/checks.py`, which runs Pillow and numpy over one frame:
   - size, and blank or black;
   - the main colours, by median-cut quantizing;
   - colour pairs that merge under deuteranopia or protanopia, using the Machado 2009 matrices and
     CIELAB distance;
   - tesseract TSV on a copy at twice the size with its histogram equalized, so dim text is read;
   - from the OCR: words touching the edge, lines ending in an ellipsis, each line's WCAG contrast
     (text colour against the median of the border around the line), and expected text that is
     missing.

6. Write `lib/clip.mjs`:
   - record by piping `grim -t ppm -T <id>` frames into `ffmpeg -f image2pipe` with wallclock
     timestamps, because gpu-screen-recorder cannot see a headless output;
   - measure a clip with ffprobe and the `blackdetect` and `freezedetect` filters;
   - pull frames out with ffmpeg; `lib/sheet.py` tiles them into a contact sheet.
