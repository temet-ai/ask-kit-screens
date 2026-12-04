# ask-kit-screens

A kit for [ask-kit](https://github.com/temet-ai/ask-kit) that captures running native apps on a
Hyprland desktop and checks the frames. It is for apps a browser cannot load: herdr-app, Quickshell
panels, TUIs and any other window.

## What it answers

- A frame of a window as it is now. The capture is the window's own surface at its current size,
  even when the window is on another workspace, with no bar, dock, notification or cursor over it.
- A frame of a window at an exact size, such as 1200x630 for a preview image or a cover. The kit
  puts the window on a temporary headless output at that size, captures it and puts everything
  back.
- A short demo clip of a window, as it is or staged at a size. For herdr-app, the clip can switch
  tabs at set seconds.
- Measured checks of a frame:
  - its size;
  - whether it is blank or black;
  - text cut off at the edge or cut short with an ellipsis;
  - low-contrast text, and expected text that is missing;
  - colour pairs that red-green colour blindness merges.
- Measured checks of a clip: its length and frame rate, black and frozen stretches, and a contact
  sheet.
- A look by a vision model (Claude Haiku through the `claude` CLI, or the model `LOOK_MODEL` or
  the call names). It answers what the measurements cannot, and, when asked (`taste: true`), names
  the verdicts in the taste file's Visual work section that a frame runs into.
- Where earlier captures are, so they can go to the animator kit for covers and demo clips.

Example asks:

```
ask about screens: capture herdr-app at 1200x630 for a preview image (act)
ask about screens: is ~/Pictures/screens/2026-01-01/herdr-app-101500.png 1200x630, and is any text cut off?
ask about screens: record a 6 second clip of the md-view tab in herdr-app at 1600x1000 (act)
```

## What it changes

A plain capture changes nothing. These calls change the desktop and need `act`:

- `screens.stage`, and `screens.record` with a `size` or a `launch` command. They:
  - pause the monitor-config services named in `HOLD_SERVICES`;
  - make a headless output named `SCREENS-STAGE` at the size and scale 1;
  - move the window to a special workspace shown there, or open the program there;
  - may set herdr-app's zoom, space, tab or layout.
- `screens.restore`.

Afterwards the stage restores, in reverse order:

- windows: workspace, place in the tiling, floating, size, fullscreen state;
- focus, and the cursor if it was left on the stage;
- Hyprland's zoom and herdr-app's view;
- the files in `RESTORE_FILES`;
- the paused services.

It then compares the desktop with the snapshot taken before and reports every difference.

A staged capture runs in a detached runner, so the time limit on an ask cannot cut it off halfway.
Before each change, the runner writes how to undo it to a journal. If the runner fails or is killed,
the desktop is still put back:

- if the runner stops on a signal, it restores the journal before it exits;
- if it is killed outright, a watchdog process restores the journal;
- if both are gone, the next call to the kit restores it.

Password managers, keyrings, login, banking and private-browsing windows are never captured. A
terminal is captured only when the request names that window.

## Install

```
Read ~/.config/ask-kit/AGENTS.md, then add this kit: github.com/temet-ai/ask-kit-screens
```

It needs Linux with Hyprland 0.56 or later (Lua config, `hyprctl output create headless`,
`hl.dsp.*`), and these programs:

- grim 1.5 or later, for `-T`, the capture of one window;
- ffmpeg;
- python3 with Pillow and numpy;
- tesseract.

`look` also needs the `claude` CLI. A `herdr-app` on PATH is used only when a herdr-app window is
staged with zoom or herdr commands.

## Settings

| Key | What | Default |
|---|---|---|
| `SHOTS_DIR` | where frames and clips go, one folder per day, with `index.jsonl` | `~/Pictures/screens` |
| `HOLD_SERVICES` | user units paused while a stage exists | detected: `hyprmoncfgd`, `kanshi` or `shikane` when active |
| `RESTORE_FILES` | files kept and written back if they change | detected: `~/.config/hypr/hyprmoncfg-monitors.lua` when present |
| `TASTE_FILE` | the taste file `look` checks against | the taste kit's `TASTE_FILE` |
| `LOOK_MODEL` | the Claude model `look` runs on: `haiku`, `sonnet`, `opus` or a `claude-...` id | `haiku` |

## Tests

```
node --test tests/
```

The tests run offline. They use a fake Hyprland and synthetic frames and clips drawn by the tests.
