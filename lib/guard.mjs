// Which windows are never captured, and masking of what OCR reads before it reaches a model.
// The patterns follow the desktop kit's (ask-kit-desktop lib.mjs), so both kits refuse the same windows.

export const DENY_CLASS =
  /1password|bitwarden|keepass|enpass|proton.?pass|lastpass|dashlane|nordpass|keeper|gnome-keyring|seahorse|kwalletmanager|polkit|pinentry|gcr-prompter|ksshaskpass|ssh-askpass/i;
export const DENY_TITLE =
  /sign.?in|log.?in|log.?on|password|passphrase|passcode|authenticat|unlock|keyring|polkit|pinentry|1password|bitwarden|keepass|two.?factor|2fa|verification code|one.?time|private browsing|incognito|inprivate|bank|paypal|payment|checkout|credit card/i;

/** Why a window is never captured, or null. */
export function denied(w) {
  if (DENY_CLASS.test(`${w.class ?? ""} ${w.initialClass ?? ""}`)) return `its class (${w.class}) is a password manager, keyring or authentication prompt`;
  if (DENY_TITLE.test(`${w.title ?? ""} ${w.initialTitle ?? ""}`)) return "its title looks like a login, password, banking or private-browsing window";
  return null;
}

// A terminal may run a coding-agent session, so it is captured only when the request names that window.
export const TERMINAL = /foot|alacritty|kitty|ghostty|wezterm|konsole|terminal|xterm|st-256color|tmux|^TUI\.|org\.omarchy\.(terminal|tui)/i;
export const isTerminal = (w) => TERMINAL.test(w.class ?? "") || TERMINAL.test(w.initialClass ?? "");

const MASKS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[private key]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g, "[email]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[token]"],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "[token]"],
  [/\b(ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abprs]|AKIA|ASIA|AIza|ya29)[A-Za-z0-9_.-]{12,}/g, "[token]"],
  [/\b[0-9a-f]{32,}\b/gi, "[hex]"],
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{28,}\b/g, "[token]"],
];

/** Email addresses and anything shaped like a token or key, replaced. */
export function mask(s) {
  let text = String(s ?? "");
  for (const [re, to] of MASKS) text = text.replace(re, to);
  return text;
}

/** Rectangles [x, y, w, h] overlap. */
export const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
