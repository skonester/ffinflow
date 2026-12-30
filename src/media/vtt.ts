// WebVTT helpers. Pure, so the timing maths is unit-testable.

const TIMING = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})([ \t]+-->[ \t]+)((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(.*)$/gm;

function toMs(timestamp: string): number {
  const [clock = "", fraction = "0"] = timestamp.split(/[.,]/);
  const seconds = clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return seconds * 1000 + Number(fraction.padEnd(3, "0"));
}

function fromMs(value: number): string {
  const ms = Math.max(0, Math.round(value));
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}

/** Drops a byte order mark, uses \n line ends, and guarantees the header browsers insist on. */
export function normalizeVtt(text: string): string {
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  return /^WEBVTT(?:[ \t\n]|$)/.test(clean) ? clean : `WEBVTT\n\n${clean}`;
}

/**
 * Shifts every cue, keeping its settings (align:, line:, position:).
 * Always call this with the original text: shifting an already shifted file compounds the delay.
 */
export function shiftVtt(text: string, delaySeconds: number): string {
  if (!delaySeconds) return text;
  const delay = delaySeconds * 1000;
  return text.replace(TIMING, (_line, start: string, arrow: string, end: string, settings: string) =>
    `${fromMs(toMs(start) + delay)}${arrow}${fromMs(toMs(end) + delay)}${settings}`);
}
