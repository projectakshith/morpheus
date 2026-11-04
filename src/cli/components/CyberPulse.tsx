import React, { useState, useEffect, useRef } from "react";
import { Text } from "ink";
import { theme } from "../theme";
import { getGlyphMode } from "../glyphs";

export interface TiltedLoadingBarProps {
  segments?: number;
  progress?: number; // 0..1 (optional: if omitted, smoothly advances using retro game load curve)
  startTime?: number; // timestamp ms
  showPercent?: boolean;
  showTime?: boolean;
  animated?: boolean;
  filledColor?: string;
  emptyColor?: string;
  sheenColor?: string;
}

/** Deep subtle matrix shadow for recessed background wireframe slots */
export const SUBTLE_EMPTY_SLOT_COLOR = "#16221a";

/**
 * Retro Arcade / 90s Game-Loader Tilted Progress Bar
 * Uses slanted parallelograms (▰▰▰▱▱▱) with a sweeping CRT phosphor sheen
 * inspired by classic arcade systems and game loaders.
 */
export function TiltedLoadingBar({
  segments = 24,
  progress,
  startTime,
  showPercent = true,
  showTime = false,
  animated = true,
  filledColor,
  emptyColor,
  sheenColor,
}: TiltedLoadingBarProps) {
  const [tick, setTick] = useState(0);
  const mountTimeRef = useRef<number>(Date.now());

  useEffect(() => {
    if (!animated) return;
    const timer = setInterval(() => {
      setTick((prev) => (prev + 1) % 10000);
    }, 75);
    return () => clearInterval(timer);
  }, [animated]);

  const start = startTime ?? mountTimeRef.current;
  const elapsedSec = Math.max(0, (Date.now() - start) / 1000);

  // If determinate progress (0..1) is passed, use it;
  // otherwise, emulate classic retro game loader easing that starts fast and asymptotically decelerates near 96%
  const currentProgress =
    typeof progress === "number"
      ? Math.min(1, Math.max(0, progress))
      : Math.min(0.96, Math.max(0.06, 1 - Math.exp(-elapsedSec / 4.8)));

  const clampedSegments = Math.max(4, Math.min(64, segments));
  const filledCount = Math.min(
    clampedSegments,
    Math.max(1, Math.round(currentProgress * clampedSegments))
  );

  const isAscii = getGlyphMode() === "ascii";
  const filledChar = isAscii ? "/" : "▰";
  const emptyChar = isAscii ? "-" : "▱";

  // Phosphor scanline sheen wave traveling across filled blocks
  const waveCycle = filledCount + 6;
  const wavePos = tick % waveCycle;

  const barSegments = Array.from({ length: clampedSegments }, (_, i) => {
    const isFilled = i < filledCount;
    if (isFilled) {
      const isWavePeak = animated && i === wavePos;
      const isWaveShoulder = animated && Math.abs(i - wavePos) === 1;
      const isLeadingEdge = i === filledCount - 1;

      const segColor = isWavePeak
        ? (sheenColor ?? theme.text)
        : isWaveShoulder || isLeadingEdge
        ? theme.accentBright
        : (filledColor ?? theme.accentBright);

      const isBold = isWavePeak || isWaveShoulder || isLeadingEdge;

      return (
        <Text key={i} color={segColor} bold={isBold}>
          {filledChar}
        </Text>
      );
    }

    return (
      <Text key={i} color={emptyColor ?? SUBTLE_EMPTY_SLOT_COLOR} dimColor={!emptyColor} bold={false}>
        {emptyChar}
      </Text>
    );
  });

  const pct = Math.round(currentProgress * 100);
  const pctStr = `${pct}%`.padStart(4, " ");

  return (
    <Text>
      {barSegments}
      {showPercent && <Text color={theme.muted}> {pctStr}</Text>}
      {showTime && <Text color={theme.secondary}> [{elapsedSec.toFixed(1)}s]</Text>}
    </Text>
  );
}

export interface OscillatingTiltedBarProps {
  width?: number;
  blockWidth?: number;
  intervalMs?: number;
  color?: string;
  gradient?: string[];
  emptyColor?: string;
  sheenColor?: string;
  bold?: boolean;
  label?: string;
}

/**
 * High-tech phosphor green gradient from trailing tail to leading head.
 */
export const PHOSPHOR_GREEN_GRADIENT = [
  "#1b4332", // deep tail
  "#2d6a4f",
  "#40916c",
  "#52b788",
  "#00ff88", // bright neon matrix green
  "#d8f3dc", // electric mint-white phosphor tip
];

/**
 * Smooth Harmonic Ease-In-Out: (1 - cos(pi * t)) / 2
 * Yields continuous, fluid acceleration and gentle turnaround with zero cell skipping.
 */
function harmonicEaseInOut(t: number): number {
  return (1 - Math.cos(Math.PI * t)) / 2;
}

/**
 * Swift Oscillating Tilted Radar / Scanner Bar with Green Gradient & Harmonic Smoothing
 * Sweeps a solid block of tilted parallelograms back and forth smoothly (24ms frame rate)
 * with continuous cell progression, deep shadowy background slots, and phosphor leading edge.
 */
export function OscillatingTiltedBar({
  width = 14,
  blockWidth = 4,
  intervalMs = 24,
  color,
  gradient = PHOSPHOR_GREEN_GRADIENT,
  emptyColor,
  sheenColor = "#ffffff",
  bold = true,
  label,
}: OscillatingTiltedBarProps) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setTick((t) => (t + 1) % 10000);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);

  const clampedWidth = Math.max(6, width);
  const clampedBlock = Math.min(Math.max(2, blockWidth), Math.floor(clampedWidth / 2));
  const travel = Math.max(1, clampedWidth - clampedBlock);

  // Smooth 26-frame cycle @ 24ms ≈ 620ms fluid roundtrip with 0-1 cell step deltas
  const totalCycle = 26;
  const half = totalCycle / 2;
  const frameInCycle = tick % totalCycle;
  const isForward = frameInCycle <= half;
  const rawP = isForward ? frameInCycle / half : (totalCycle - frameInCycle) / half;
  const easedP = harmonicEaseInOut(rawP);
  const offset = Math.min(travel, Math.max(0, Math.round(easedP * travel)));

  const isAscii = getGlyphMode() === "ascii";
  const filledChar = isAscii ? "/" : "▰";
  const emptyChar = isAscii ? "-" : "▱";

  const segs = Array.from({ length: clampedWidth }, (_, i) => {
    const isFilled = i >= offset && i < offset + clampedBlock;
    if (isFilled) {
      const idxInBlock = i - offset;
      const isLead = isForward ? idxInBlock === clampedBlock - 1 : idxInBlock === 0;

      let segColor: string;
      if (gradient && gradient.length > 0) {
        const normPos = isForward
          ? idxInBlock / Math.max(1, clampedBlock - 1)
          : (clampedBlock - 1 - idxInBlock) / Math.max(1, clampedBlock - 1);
        const gradIdx = Math.min(gradient.length - 1, Math.max(0, Math.floor(normPos * gradient.length)));
        segColor = isLead ? (sheenColor ?? gradient[gradient.length - 1]) : gradient[gradIdx];
      } else {
        segColor = isLead ? (sheenColor ?? theme.text) : (color ?? theme.accentBright);
      }

      return (
        <Text key={i} color={segColor} bold={bold || isLead}>
          {filledChar}
        </Text>
      );
    }

    return (
      <Text key={i} color={emptyColor ?? SUBTLE_EMPTY_SLOT_COLOR} dimColor={!emptyColor} bold={false}>
        {emptyChar}
      </Text>
    );
  });

  return (
    <Text>
      {segs}
      {label ? <Text color={color ?? theme.accentBright} italic>  {label}</Text> : null}
    </Text>
  );
}

/**
 * Backward-compatible CyberPulse export, defaulting to a swift green-gradient tilted pulse.
 */
export function CyberPulse(props: Partial<OscillatingTiltedBarProps>) {
  return (
    <OscillatingTiltedBar
      width={props.width ?? 8}
      blockWidth={props.blockWidth ?? 3}
      {...props}
    />
  );
}
