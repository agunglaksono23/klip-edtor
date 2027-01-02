/**
 * Pure helpers to snap clip trim points (sourceEnd / sourceStart) to natural
 * silence pauses or transcript phrase/sentence boundaries so edits never chop
 * a speaker off mid-word or mid-sentence.
 */

export interface SpeechBoundarySegment {
  start: number;
  end: number;
  text?: string;
}

export interface SilenceBoundaryInterval {
  start: number;
  end: number;
}

export interface SnapEndOptions {
  sourceStart: number;
  targetEnd: number;
  minEnd: number;
  maxEnd: number;
  transcriptRows?: SpeechBoundarySegment[];
  silenceIntervals?: SilenceBoundaryInterval[];
  /** Maximum seconds we may pull targetEnd earlier to hit a clean boundary. */
  searchBackSec?: number;
  /** Maximum seconds we may extend targetEnd later (capped at maxEnd) to finish a sentence. */
  searchForwardSec?: number;
}

const SENTENCE_END_RE = /[.!?…]["')\]\s]*$/;
const CLAUSE_END_RE = /[,;:—–]["')\]\s]*$/;

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function isStrictlyInsideSpeech(t: number, rows: SpeechBoundarySegment[]): SpeechBoundarySegment | null {
  for (const r of rows) {
    if (r.end - r.start < 0.22) continue;
    if (t > r.start + 0.08 && t < r.end - 0.08) return r;
  }
  return null;
}

/**
 * Returns a natural end timestamp close to `targetEnd` within `[minEnd, maxEnd]`.
 * Priority:
 *  1. Complete sentence ending (`.`, `!`, `?`, `…`) near `targetEnd`
 *  2. Natural silence interval start (+ small tail pad) near `targetEnd`
 *  3. Phrase/clause ending (`,`, `;`, `:`) or subtitle segment end near `targetEnd`
 *  4. Avoid landing strictly inside an active spoken subtitle row
 */
export function snapEndToSafeBoundary(opts: SnapEndOptions): number {
  const minEnd = Math.max(opts.sourceStart + 0.3, opts.minEnd);
  const maxEnd = Math.max(minEnd, opts.maxEnd);
  const target = Math.max(minEnd, Math.min(maxEnd, opts.targetEnd));
  const backSec = Math.max(0.4, opts.searchBackSec ?? 2.2);
  const fwdSec = Math.max(0.15, opts.searchForwardSec ?? 0.9);
  const rows = opts.transcriptRows ?? [];
  const silences = opts.silenceIntervals ?? [];

  if (rows.length === 0 && silences.length === 0) {
    return round2(target);
  }

  const windowMin = Math.max(minEnd, target - backSec);
  const windowMax = Math.min(maxEnd, target + fwdSec);

  interface Candidate {
    time: number;
    score: number;
  }
  const candidates: Candidate[] = [];

  // 1. Transcript segment endings
  for (const r of rows) {
    const endPad = Math.min(maxEnd, r.end + 0.08);
    if (endPad < windowMin || endPad > windowMax) continue;
    // Skip if that pad lands inside the next spoken line
    if (isStrictlyInsideSpeech(endPad, rows)) continue;
    const dist = Math.abs(endPad - target);
    const overPenalty = endPad > target ? (endPad - target) * 18 : 0;
    const text = (r.text ?? '').trim();
    const punctBonus = SENTENCE_END_RE.test(text)
      ? 45
      : CLAUSE_END_RE.test(text)
        ? 25
        : 12;
    candidates.push({
      time: endPad,
      score: 100 + punctBonus - dist * 16 - overPenalty,
    });
  }

  // 2. Silence interval boundaries (entering natural pause is ideal)
  for (const s of silences) {
    const dur = s.end - s.start;
    if (dur < 0.18) continue;
    // Prefer slightly after entering the silence so final consonant decays naturally
    const point = Math.min(s.end, s.start + Math.min(0.12, dur * 0.4));
    if (point < windowMin || point > windowMax) continue;
    if (isStrictlyInsideSpeech(point, rows)) continue;
    const dist = Math.abs(point - target);
    const overPenalty = point > target ? (point - target) * 16 : 0;
    const pauseBonus = Math.min(28, dur * 22);
    candidates.push({
      time: point,
      score: 96 + pauseBonus - dist * 15 - overPenalty,
    });
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    return round2(Math.max(minEnd, Math.min(maxEnd, candidates[0].time)));
  }

  // 3. Hard guard: if target sits strictly inside a spoken segment, snap to its nearest edge
  const active = isStrictlyInsideSpeech(target, rows);
  if (active) {
    const before = active.start - 0.06;
    const after = active.end + 0.08;
    const canBefore = before >= minEnd;
    const canAfter = after <= maxEnd;
    if (canBefore && canAfter) {
      return round2(Math.abs(target - before) <= Math.abs(after - target) ? before : after);
    }
    if (canAfter && after - target <= fwdSec + 0.6) {
      return round2(after);
    }
    if (canBefore) {
      return round2(before);
    }
  }

  return round2(target);
}
