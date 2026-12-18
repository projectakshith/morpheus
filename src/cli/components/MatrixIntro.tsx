import React from "react";
import { Text } from "ink";
import type { FeedLine } from "../types";
import { getMorpheusPixel } from "../../display/morpheusArt";
import { hexToRgb, theme } from "../theme";

function fgHex(hex: string, italic = false, bold = false): string {
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[38;2;${r};${g};${b}${bold ? ";1" : ""}${italic ? ";3" : ""}m`;
}

function bgHex(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[48;2;${r};${g};${b}m`;
}

function scaleHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  const scale = (value: number) => Math.max(0, Math.min(255, Math.round(value * factor)));
  return `#${[scale(r), scale(g), scale(b)].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function mixHex(from: string, to: string, t: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const mix = (left: number, right: number) => Math.max(0, Math.min(255, Math.round(left + (right - left) * t)));
  return `#${[mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

const HERO_STOPS: Array<[number, [number, number, number]]> = [
  [0.00, [ 24,  28,  22]],
  [0.18, [ 36,  48,  30]],
  [0.38, [ 68, 102,  52]],
  [0.58, [115, 158,  90]],
  [0.78, [152, 217, 118]],
  [0.90, [ 67,  96,  52]],
  [1.00, [ 22,  20,  21]],
];

function clampColor(v: number, lo = 0, hi = 255): number {
  return Math.max(lo, Math.min(hi, Math.floor(v)));
}

function getHeroColor(t: number): [number, number, number] {
  const ct = Math.max(0, Math.min(1, t));
  for (let i = 0; i < HERO_STOPS.length - 1; i++) {
    const [t0, c0] = HERO_STOPS[i];
    const [t1, c1] = HERO_STOPS[i + 1];
    if (ct >= t0 && ct <= t1) {
      const f = (ct - t0) / (t1 - t0);
      const r = c0[0] + (c1[0] - c0[0]) * f;
      const g = c0[1] + (c1[1] - c0[1]) * f;
      const b = c0[2] + (c1[2] - c0[2]) * f;
      return [r, g, b];
    }
  }
  return HERO_STOPS[HERO_STOPS.length - 1][1];
}

const HERO_DITHERS = [" ", " ", "░", "▒", "░", " ", "·"];
const MATRIX_CHARS = "0101XYZ0123456789ABCDEF01$#@%&*<>+=-/:;~";

function colHash(x: number): number {
  const v = Math.sin(x * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}

function fastNoise(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) ^ (x >> 3);
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) & 0x7fffffff) / 0x7fffffff;
}

export const MATRIX_QUOTES = [
  "There is no spoon.",
  "Follow the white rabbit.",
  "I know kung fu.",
  "Free your mind.",
  "What is real?",
  "Welcome to the desert of the real.",
  "The Matrix has you.",
  "Knock, knock, Neo.",
  "Choice. The problem is choice.",
  "Wake up, Neo...",
  "The answer is out there, Neo.",
  "I can only show you the door.",
  "You take the red pill...",
  "Dodge this.",
  "Ignorance is bliss.",
];

const BRAILLE_DOTS = ["⠶", "⠾", "⠿", "⠷", "⠵", "⠯", "⠮", "⠺"];

interface StripCell {
  ch: string;
  kind: "title" | "sub" | "sap" | "num" | "badge" | "dots" | "quote";
  bold?: boolean;
}

const TYPE_END = 0.12;
const RAIN_START = 0.26;
const DECODING_KINDS = new Set<StripCell["kind"]>(["title", "sub", "num"]);

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(v: number): number {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
}

function glyphAt(i: number, tick: number, seed = 0): string {
  return MATRIX_CHARS[Math.floor(fastNoise(i + seed * 31, tick) * MATRIX_CHARS.length) % MATRIX_CHARS.length];
}

/* Typed text whose next few characters flicker as glyphs before settling. */
function decodeText(text: string, t: number, tick: number, seed = 0): Array<{ ch: string; settled: boolean } | null> {
  const chars = Array.from(text);
  if (t >= 1) return chars.map((ch) => ({ ch, settled: true }));
  const done = Math.floor(t * chars.length);
  return chars.map((ch, i) => {
    if (i < done) return { ch, settled: true };
    if (i < done + 3 && ch !== " ") return { ch: glyphAt(i, tick, seed), settled: false };
    return null;
  });
}

export function buildFullScreenIntro(
  width: number,
  height: number,
  progress: number,
  tick: number,
  quote?: string,
  greetName?: string
): FeedLine[] {
  const W = Math.max(20, width);
  const H = Math.max(8, height);
  const bgRgb = hexToRgb(theme.bg);

  const rainProgress = greetName ? Math.max(0, (progress - RAIN_START) / (1 - RAIN_START)) : progress;

  const rawQuote = quote || MATRIX_QUOTES[0];
  const fullQuote = `· ${rawQuote} ·`;
  const quoteText = fullQuote.length <= W - 4 ? fullQuote : rawQuote.length <= W - 2 ? rawQuote : "";

  const stripY = Math.floor(H / 2);

  const greet = new Map<string, { ch: string; settled: boolean }>();
  if (greetName) {
    const text = `wake up, ${greetName}…`;
    const typed = clamp01(progress / TYPE_END);
    const x0 = Math.max(0, Math.floor((W - Array.from(text).length) / 2));
    let x = x0;
    for (const c of decodeText(text, typed, tick)) {
      if (!c) break;
      if (x < W) greet.set(`${x},${stripY}`, c);
      x++;
    }
    if (((tick >> 3) & 1) === 0 && x < W) greet.set(`${x},${stripY}`, { ch: "▌", settled: true });
  }
  const quoteY = Math.max(1, Math.min(stripY - 3, Math.floor(H * 0.1)));

  const cells = new Map<string, StripCell>();
  const setCell = (x: number, y: number, ch: string, kind: StripCell["kind"], bold = false) => {
    if (x >= 0 && x < W && y >= 0 && y < H && ch !== " ") {
      cells.set(`${x},${y}`, { ch, kind, bold });
    }
  };
  const setStr = (x: number, y: number, str: string, kind: StripCell["kind"], bold = false) => {
    for (let i = 0; i < str.length; i++) {
      setCell(x + i, y, str[i], kind, bold);
    }
  };

  if (quoteText && H >= 11) {
    const qX = Math.floor((W - quoteText.length) / 2);
    setStr(qX, quoteY, quoteText, "quote", false);
  }

  const brailleStr = [
    BRAILLE_DOTS[(tick + 0) % BRAILLE_DOTS.length],
    BRAILLE_DOTS[(tick + 1) % BRAILLE_DOTS.length],
    BRAILLE_DOTS[(tick + 2) % BRAILLE_DOTS.length],
    BRAILLE_DOTS[(tick + 3) % BRAILLE_DOTS.length],
  ].join("");

  const isWide = W >= 72;
  if (isWide) {
    const leftMargin = Math.max(3, Math.floor(W * 0.04));
    const title = W >= 95 ? "MORPHEUS  FORWARD" : "MORPHEUS  CORE";
    const sub = "AGENTIC HARNESS";

    setStr(leftMargin, stripY, "M/", "title", true);
    setStr(leftMargin + 4, stripY, "●●", "sap", true);
    setStr(leftMargin + 8, stripY, "01", "num", true);

    const textX = leftMargin + 13;
    setStr(textX, stripY - 1, title, "title", true);
    setStr(textX, stripY + 1, sub, "sub", false);

    const centerBox = "████";
    const centerFullWidth = centerBox.length + 2 + brailleStr.length;
    const centerX = Math.floor((W - centerFullWidth) / 2);
    setStr(centerX, stripY, centerBox, "badge", true);
    setStr(centerX + centerBox.length + 2, stripY, brailleStr, "dots", true);

    const rightX = W - leftMargin - 10;
    if (rightX > centerX + centerFullWidth + 4) {
      setStr(rightX, stripY, "M/", "title", true);
      setStr(rightX + 4, stripY, "●●", "sap", true);
      setStr(rightX + 8, stripY, "01", "num", true);
    }
  } else {
    const title = "M O R P H E U S";
    const sub = "agentic harness";
    setStr(Math.floor((W - title.length) / 2), stripY - 1, title, "title", true);

    const centerBox = "████";
    const midStr = `M/  ●●  01    ${centerBox}  ${brailleStr}`;
    const midX = Math.floor((W - midStr.length) / 2);
    setStr(midX, stripY, "M/", "title", true);
    setStr(midX + 4, stripY, "●●", "sap", true);
    setStr(midX + 8, stripY, "01", "num", true);
    setStr(midX + 14, stripY, centerBox, "badge", true);
    setStr(midX + 14 + centerBox.length + 2, stripY, brailleStr, "dots", true);

    setStr(Math.floor((W - sub.length) / 2), stripY + 1, sub, "sub", false);
  }

  const lines: FeedLine[] = [];

  for (let y = 0; y < H; y++) {
    const t = y / Math.max(1, H - 1);
    let line = "";
    let lastBg = "";
    let lastFg = "";

    for (let x = 0; x < W; x++) {
      const seed = colHash(x);
      const delay = seed * 0.15;
      const speed = 0.9 + colHash(x * 5 + 19) * 0.25;
      const rainP = Math.min(1, Math.max(0, (rainProgress - delay) / 0.42));
      const frontier = rainP * (H + 6) * speed;
      const dist = frontier > 0 ? frontier - y : -Infinity;

      const cell = cells.get(`${x},${y}`);
      let ch = " ";
      let bgCode = "";
      let fgCode = "";

      if (dist >= 3) {
        const wave =
          Math.sin(x * 0.28 + y * 0.2 + tick * 0.05) * 0.05 +
          Math.sin(x * 0.11 - y * 0.15) * 0.04;
        const grain = fastNoise(x, y + (tick & 7)) - 0.5;
        const localT = Math.max(0, Math.min(1, t + wave));
        const [hr, hg, hb] = getHeroColor(localT);

        // Blend the hero gradient into the frame background at the top and
        // bottom edges (by row) so the art fades into theme.bg instead of
        // sitting on a hard-edged band that clashes with the surrounding UI.
        const edgeFade = smoothstep(Math.min(1, Math.min(t, 1 - t) / 0.28));
        const r = bgRgb[0] + (hr - bgRgb[0]) * edgeFade;
        const g = bgRgb[1] + (hg - bgRgb[1]) * edgeFade;
        const b = bgRgb[2] + (hb - bgRgb[2]) * edgeFade;

        const noiseAmp = 5 * Math.sin(t * Math.PI) * edgeFade;
        const gr = clampColor(r + grain * noiseAmp);
        const gg = clampColor(g + grain * noiseAmp);
        const gb = clampColor(b + grain * noiseAmp);

        bgCode = `\x1b[48;2;${gr};${gg};${gb}m`;

        const decoding = cell && DECODING_KINDS.has(cell.kind) && dist < 7 && fastNoise(x, y + tick) < (7 - dist) / 4;
        if (cell && decoding) {
          ch = glyphAt(x, tick, y);
          fgCode = "\x1b[38;2;152;217;118;1m";
        } else if (cell) {
          ch = cell.ch;
          if (cell.kind === "badge") {
            fgCode = "\x1b[38;2;255;255;255;1m";
          } else if (cell.kind === "title") {
            fgCode = "\x1b[38;2;255;238;210;1m";
          } else if (cell.kind === "num") {
            fgCode = "\x1b[38;2;218;204;167;1m";
          } else if (cell.kind === "sap") {
            fgCode = "\x1b[38;2;165;240;135;1m";
          } else if (cell.kind === "sub") {
            fgCode = "\x1b[38;2;165;240;135m";
          } else if (cell.kind === "dots") {
            fgCode = "\x1b[38;2;165;240;135;1m";
          } else {
            fgCode = "\x1b[38;2;218;204;167m";
          }
        } else {
          const charIdx = Math.floor(Math.abs(grain) * HERO_DITHERS.length) % HERO_DITHERS.length;
          ch = t < 0.72 ? HERO_DITHERS[charIdx] : " ";
          const fgr = clampColor(gr + 26 * edgeFade);
          const fgg = clampColor(gg + 20 * edgeFade);
          const fgb = clampColor(gb + 14 * edgeFade);
          fgCode = `\x1b[38;2;${fgr};${fgg};${fgb}m`;
        }
      } else if (dist >= 0) {
        if (cell) {
          ch = cell.ch;
          bgCode = "\x1b[48;2;28;46;28m";
          fgCode = dist < 1 ? "\x1b[38;2;255;255;255;1m" : "\x1b[38;2;210;255;195;1m";
        } else {
          const charIdx = (x * 7 + y * 13 + tick) % MATRIX_CHARS.length;
          const matrixChar = MATRIX_CHARS[charIdx];
          const step = Math.floor(dist);
          if (step === 0) {
            bgCode = "\x1b[48;2;22;34;22m";
            fgCode = "\x1b[38;2;240;255;240;1m";
            ch = matrixChar;
          } else if (step === 1) {
            bgCode = "\x1b[48;2;18;26;18m";
            fgCode = "\x1b[38;2;152;217;118;1m";
            ch = matrixChar;
          } else {
            bgCode = "\x1b[48;2;16;22;16m";
            fgCode = "\x1b[38;2;95;145;75m";
            ch = matrixChar;
          }
        }
      } else {
        bgCode = `\x1b[48;2;${bgRgb[0]};${bgRgb[1]};${bgRgb[2]}m`;
        const letter = greet.get(`${x},${y}`);
        if (letter) {
          const swallowing = dist > -3 || !letter.settled;
          ch = swallowing ? glyphAt(x, tick, y) : letter.ch;
          fgCode = dist > -3 ? "\x1b[38;2;152;217;118;1m" : letter.settled ? "\x1b[38;2;210;255;195;1m" : "\x1b[38;2;95;145;75m";
        } else if (cell && !greetName) {
          ch = cell.ch;
          if (cell.kind === "badge") {
            fgCode = "\x1b[38;2;95;135;85m";
          } else if (cell.kind === "title" || cell.kind === "num") {
            fgCode = "\x1b[38;2;90;135;80;1m";
          } else if (cell.kind === "sap" || cell.kind === "sub") {
            fgCode = "\x1b[38;2;75;115;65m";
          } else if (cell.kind === "dots") {
            fgCode = "\x1b[38;2;65;105;55m";
          } else {
            fgCode = "\x1b[38;2;85;110;80m";
          }
        } else {
          fgCode = `\x1b[38;2;${bgRgb[0]};${bgRgb[1]};${bgRgb[2]}m`;
          ch = " ";
        }
      }

      if (bgCode !== lastBg) {
        line += bgCode;
        lastBg = bgCode;
      }
      if (fgCode !== lastFg) {
        line += fgCode;
        lastFg = fgCode;
      }
      line += ch;
    }

    line += "\x1b[0m";

    lines.push({
      id: `full_intro_${y}`,
      threadId: "intro",
      node: <Text wrap="truncate-end">{line}</Text>,
    });
  }

  return lines;
}

export interface HeroParallax {
  nx: number;
  ny: number;
  active?: boolean;
}

export function buildHeroFeedLines(
  width: number,
  totalLines: number,
  quote?: string,
  tick = 0,
  parallax?: HeroParallax
): FeedLine[] {
  const W = Math.max(20, width);
  const H = Math.max(4, totalLines);
  const rawQuote = quote || MATRIX_QUOTES[0];
  const nx = parallax?.nx ?? 0;
  const ny = parallax?.ny ?? 0;
  const lines: FeedLine[] = [];
  const midY = Math.floor(H / 2);
  const artAnchorX = W >= 70 ? Math.floor(W * 0.64) : Math.floor(W / 2);
  const cursorX = ((nx + 1) * 0.5) * W;
  const cursorY = ((ny + 1) * 0.5) * H;

  const textRows: Record<number, Array<{ text: string; color: string }>> = {};
  const topPad = Math.max(0, Math.floor((H - 4) / 2));

  const accentBase = hexToRgb(theme.accent);
  const attackness = Math.max(0, Math.min(1, (accentBase[0] - accentBase[1]) / 120));
  const feedBg = bgHex(theme.bg);
  const textBg = bgHex(theme.bg);
  const emptyFg = fgHex(theme.bg);
  const titleColor = mixHex("#ffeed2", theme.text, attackness);
  const accentColor = mixHex("#a5f087", theme.accentBright, attackness);
  const numberColor = mixHex("#dacca7", theme.secondary, attackness);
  const quoteColor = mixHex("#dacca7", theme.muted, attackness);
  const warmPixel = (r: number, g: number, b: number): [number, number, number] => {
    if (attackness <= 0) return [r, g, b];
    const redBoost = 52 * attackness;
    const greenCut = 0.32 * attackness;
    const blueCut = 0.42 * attackness;
    return [
      Math.min(255, Math.round(r + redBoost)),
      Math.round(g * (1 - greenCut)),
      Math.round(b * (1 - blueCut)),
    ];
  };

  textRows[topPad + 0] = [
    { text: "M/ ", color: fgHex(titleColor, false, true) },
    { text: "●● ", color: fgHex(accentColor, false, true) },
    { text: "01", color: fgHex(numberColor, false, true) },
  ];
  textRows[topPad + 1] = [
    { text: "▰ ", color: fgHex(accentColor, false, true) },
    { text: "morpheus", color: fgHex(titleColor, false, true) },
  ];
  if (topPad + 3 < H) {
    const maxQuoteLen = Math.max(15, Math.floor(W * 0.45));
    const dispQuote = rawQuote.length > maxQuoteLen ? rawQuote.slice(0, maxQuoteLen - 3) + "..." : rawQuote;
    textRows[topPad + 3] = [{ text: `"${dispQuote}"`, color: fgHex(quoteColor, true) }];
  }

  const [bgR, bgG, bgB] = hexToRgb(theme.bg);
  const [rainHeadR, rainHeadG, rainHeadB] = hexToRgb(accentColor);
  const [rainTailR, rainTailG, rainTailB] = hexToRgb(theme.accent);
  const glintColor = mixHex("#b8f59b", theme.accentBright, attackness);
  const [glintR, glintG, glintB] = hexToRgb(glintColor);
  const sweepPhase = tick > 0 ? tick % 42 : -1;

  for (let y = 0; y < H; y++) {
    const srcY = 25 + (y - midY);

    interface Cell {
      ch: string;
      fg: string;
      bg: string;
    }
    const rowCells: Cell[] = [];

    for (let x = 0; x < W; x++) {
      const srcX = 60 + (x - artAnchorX);
      const inPortraitBand = Math.abs(y - midY) <= 10;
      const sampleX = Math.max(0, Math.min(119, srcX));
      const pixel = inPortraitBand ? getMorpheusPixel(sampleX, srcY) : null;
      // Full-width widescreen strip from left end to right end with soft top/bottom & outer-end fade
      const vertFade = inPortraitBand ? smoothstep((10 - Math.abs(y - midY)) / 3) : 0;
      const leftEndFade = smoothstep((x - 1) / 26);
      const rightEndFade = smoothstep((W - 1 - x) / 10);
      const portraitFade = inPortraitBand ? vertFade * leftEndFade * rightEndFade : 0;
      const fade = pixel && pixel.char !== " " ? portraitFade : 0;

      if (pixel && pixel.char !== " " && fade >= 0.06) {
        let [r, g, b] = warmPixel(pixel.r, pixel.g, pixel.b);

        if (srcX >= 48 && srcX <= 82 && [":", "-", "+", ".", "*", "\\", "/", "=", "`"].includes(pixel.char)) {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum > 25) {
            const boost = Math.min(1.35, 180 / Math.max(1, lum));
            r = Math.min(240, Math.floor(r * boost));
            g = Math.min(255, Math.floor(g * boost));
            b = Math.min(240, Math.floor(b * boost));
          }
        }

        // Aspect-corrected distance from mouse cursor (terminal cells are ~2x taller than wide)
        const cursorDist = parallax?.active
          ? Math.hypot((x - cursorX) * 0.55, y - cursorY)
          : 999;

        // Subtle fluid ambient wave across portrait highlights
        if (tick > 0) {
          const wave = (Math.sin(tick * 0.14 + srcX * 0.08 - srcY * 0.12) * 0.5 + 0.5) * 0.1;
          r = Math.min(255, Math.round(r + (glintR - r) * wave));
          g = Math.min(255, Math.round(g + (glintG - g) * wave));
          b = Math.min(255, Math.round(b + (glintB - b) * wave));
        }

        // Smooth cursor light aura flowing across the portrait without shifting geometry
        if (cursorDist < 15) {
          const glow = smoothstep(1 - cursorDist / 15) * 0.42;
          r = Math.min(255, Math.round(r + (glintR - r) * glow));
          g = Math.min(255, Math.round(g + (glintG - g) * glow));
          b = Math.min(255, Math.round(b + (glintB - b) * glow));
        }

        // Emerald reflection across Morpheus's sunglasses: tracks cursor when hovering, sweeps gently when idle
        const glintTarget = parallax?.active
          ? 65 + nx * 18 + (srcY - 25) * 1.4
          : sweepPhase >= 0 && sweepPhase < 18
          ? 44 + sweepPhase * 2.4 + (srcY - 25) * 1.4
          : -999;
        if (glintTarget > -100 && srcX >= 46 && srcX <= 84 && srcY >= 21 && srcY <= 29) {
          const glintDist = Math.abs(srcX - glintTarget);
          if (glintDist < 3.5) {
            const glint = (1 - glintDist / 3.5) * 0.55;
            r = Math.round(r + (glintR - r) * glint);
            g = Math.round(g + (glintG - g) * glint);
            b = Math.round(b + (glintB - b) * glint);
          }
        }

        r = Math.round(bgR + (r - bgR) * fade);
        g = Math.round(bgG + (g - bgG) * fade);
        b = Math.round(bgB + (b - bgB) * fade);

        rowCells.push({
          ch: pixel.char,
          fg: `\x1b[38;2;${r};${g};${b}m`,
          bg: feedBg,
        });
      } else {
        // Matrix digital rain across the background: higher stream density & glow in columns near the cursor
        let rainCell: Cell | null = null;
        const inTextZone = textRows[y] !== undefined && x < 42;
        const rainMask = inTextZone ? 0 : smoothstep((0.45 - portraitFade) / 0.35);
        if (tick > 0 && rainMask > 0.05) {
          const colDist = parallax?.active ? Math.abs(x - cursorX) : 999;
          const rowDist = parallax?.active ? Math.abs(y - cursorY) : 999;
          const colProx = colDist < 16 ? smoothstep(1 - colDist / 16) : 0;
          const rowProx = rowDist < 10 ? smoothstep(1 - rowDist / 10) : 0;
          const streamWake = colProx * rowProx;
          const h = colHash(x);
          const density = 0.20 + streamWake * 0.45;
          if (h < density) {
            const speed = 0.35 + colHash(x * 3 + 1) * 0.45;
            const phase = colHash(x * 7 + 5) * 50;
            const dropY = (tick * speed + phase) % (H + 10);
            const dist = Math.floor(dropY) - y;
            if (dist >= 0 && dist < 6) {
              const bgVertFade = smoothstep(Math.min(y, H - 1 - y) / 2) * rainMask;
              const glyph = glyphAt(x * 13 + y * 29, Math.floor(tick / 6) + Math.floor(streamWake * 2));
              if (dist === 0) {
                const strength = Math.min(0.9, 0.55 + streamWake * 0.35) * bgVertFade;
                const r = Math.round(bgR + (rainHeadR - bgR) * strength);
                const g = Math.round(bgG + (rainHeadG - bgG) * strength);
                const b = Math.round(bgB + (rainHeadB - bgB) * strength);
                rainCell = { ch: glyph, fg: `\x1b[38;2;${r};${g};${b}m`, bg: feedBg };
              } else {
                const trail = Math.min(0.85, Math.pow(1 - dist / 6, 1.5) * 0.42 + streamWake * 0.25) * bgVertFade;
                const r = Math.round(bgR + (rainTailR - bgR) * trail);
                const g = Math.round(bgG + (rainTailG - bgG) * trail);
                const b = Math.round(bgB + (rainTailB - bgB) * trail);
                rainCell = { ch: glyph, fg: `\x1b[38;2;${r};${g};${b}m`, bg: feedBg };
              }
            }
          }
        }
        rowCells.push(
          rainCell ?? {
            ch: " ",
            fg: emptyFg,
            bg: feedBg,
          }
        );
      }
    }

    if (textRows[y]) {
      const segments = textRows[y];
      const totalLen = segments.reduce((sum, s) => sum + s.text.length, 0);
      const startX = 2;
      const endX = Math.min(W - 1, startX + totalLen + 2);

      for (let px = startX; px < endX; px++) {
        rowCells[px].ch = " ";
        rowCells[px].bg = textBg;
      }

      let curX = startX + 1;
      for (const seg of segments) {
        for (let i = 0; i < seg.text.length; i++) {
          if (curX < W) {
            rowCells[curX].ch = seg.text[i];
            rowCells[curX].fg = seg.color;
            rowCells[curX].bg = textBg;
            curX++;
          }
        }
      }
    }

    let lineStr = "";
    let lastFg = "";
    let lastBg = "";

    for (const cell of rowCells) {
      if (cell.bg !== lastBg) {
        lineStr += cell.bg;
        lastBg = cell.bg;
      }
      if (cell.fg !== lastFg) {
        lineStr += cell.fg;
        lastFg = cell.fg;
      }
      lineStr += cell.ch;
    }
    lineStr += "\x1b[0m";

    lines.push({
      id: `hero_${y}`,
      threadId: "hero",
      node: <Text wrap="truncate-end">{lineStr}</Text>,
    });
  }

  return lines;
}
