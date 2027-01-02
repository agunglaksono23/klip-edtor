import type { CueRole, SfxKind, SfxPackId } from '../types/clip';
import { getSfxPackMeta } from './viralStyles';

/**
 * Procedural Web Audio SFX synthesizer — ZERO external MP3 files,
 * ZERO CORS errors, instant 0ms playback in Preview AND baked straight into Export!
 *
 * Upgraded with warm soft-clipping, layered noise/harmonic body, gentle high-cut
 * smoothing, and subtle per-hit pitch variation so repeated cuts feel organic.
 */

let sharedCtx: AudioContext | null = null;
const bufferCache = new Map<string, AudioBuffer>();
const curveCache = new Map<number, Float32Array<ArrayBuffer>>();

function getLiveAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function createNoiseBuffer(ctx: BaseAudioContext, durationSec: number): AudioBuffer {
  const key = `noise-${Math.round(durationSec * 100)}-${ctx.sampleRate}`;
  const cached = bufferCache.get(key);
  if (cached) return cached;
  const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  // Warm pink-ish noise with deterministic texture so preview and export match consistently
  let seed = 0x51a7f3 + Math.round(durationSec * 997);
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < len; i++) {
    const white = nextRand();
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.950 * b2 + white * 0.048;
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.22) * 1.65));
  }
  bufferCache.set(key, buf);
  return buf;
}

function createSoftClipperCurve(drive = 1.6): Float32Array<ArrayBuffer> {
  const key = Math.round(drive * 100);
  const cached = curveCache.get(key);
  if (cached) return cached;
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(drive * x) / norm;
  }
  curveCache.set(key, curve);
  return curve;
}

function createWarmBus(ctx: BaseAudioContext, destination: AudioNode, drive = 1.35, cutoffHz = 9500): AudioNode {
  const shaper = ctx.createWaveShaper();
  shaper.curve = createSoftClipperCurve(drive);
  shaper.oversample = '2x';
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = cutoffHz;
  lp.Q.value = 0.65;
  shaper.connect(lp);
  lp.connect(destination);
  return shaper;
}

let pitchCursor = 0;
const PITCH_SEQUENCE = [0.25, -0.42, 0.68, -0.18, 0.52, -0.65, 0.12, -0.31];
function pitchFactor(jitterAmount = 0.05): number {
  const step = PITCH_SEQUENCE[pitchCursor % PITCH_SEQUENCE.length];
  pitchCursor = (pitchCursor + 1) % 1024;
  return 1 + step * jitterAmount;
}

/**
 * Call synchronously inside a user gesture (Play click / Spacebar) so browsers
 * unlock Web Audio before requestAnimationFrame triggers cut SFX.
 */
export function unlockSfxAudio(): void {
  const ctx = getLiveAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

export function triggerSfxOnContext(
  ctx: BaseAudioContext,
  destination: AudioNode,
  kind: SfxKind,
  volume = 0.72,
  startAtSec?: number,
  options?: { pitchJitter?: number }
): void {
  const gainScale = Math.max(0, Math.min(1, volume));
  if (gainScale <= 0.01) return;
  const t0 = typeof startAtSec === 'number' ? startAtSec : ctx.currentTime;
  const jitter = options?.pitchJitter ?? 0.045;
  const pMul = jitter > 0 ? pitchFactor(jitter) : 1;

  if (kind === 'whoosh') {
    // Cinema-style layered air whoosh with gentle low-end body sweep
    const bus = createWarmBus(ctx, destination, 1.25, 7800);
    const dur = 0.34;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(180 * pMul, t0);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.15, t0);
    bp.frequency.setValueAtTime(240 * pMul, t0);
    bp.frequency.exponentialRampToValueAtTime(2450 * pMul, t0 + dur * 0.46);
    bp.frequency.exponentialRampToValueAtTime(310 * pMul, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.62 * gainScale, t0 + dur * 0.36);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(gain);
    gain.connect(bus);
    src.start(t0);
    src.stop(t0 + dur + 0.03);

    // Subtle sub-air push audible on phone speakers
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(175 * pMul, t0);
    sub.frequency.exponentialRampToValueAtTime(62, t0 + 0.22);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.001, t0);
    sg.gain.linearRampToValueAtTime(0.22 * gainScale, t0 + 0.055);
    sg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
    sub.connect(sg);
    sg.connect(bus);
    sub.start(t0);
    sub.stop(t0 + 0.26);
    return;
  }

  if (kind === 'boom') {
    // Deep saturated cinema trailer hit + subtle room air tail
    const bus = createWarmBus(ctx, destination, 1.85, 2800);
    const dur = 0.72;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(148 * pMul, t0);
    osc.frequency.exponentialRampToValueAtTime(36, t0 + 0.46);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.88 * gainScale, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);

    // Punch transient
    const air = ctx.createBufferSource();
    air.buffer = createNoiseBuffer(ctx, 0.36);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1350 * pMul, t0);
    lp.frequency.exponentialRampToValueAtTime(180, t0 + 0.32);
    const ag = ctx.createGain();
    ag.gain.setValueAtTime(0.32 * gainScale, t0);
    ag.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
    air.connect(lp);
    lp.connect(ag);
    ag.connect(bus);
    air.start(t0);
    air.stop(t0 + 0.38);
    return;
  }

  if (kind === 'pop') {
    // Tight organic bubble-pop + crisp transient click (clean on TikTok/UGC cuts)
    const bus = createWarmBus(ctx, destination, 1.2, 6500);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(310 * pMul, t0);
    osc.frequency.exponentialRampToValueAtTime(790 * pMul, t0 + 0.055);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.54 * gainScale, t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(t0);
    osc.stop(t0 + 0.13);

    const snap = ctx.createBufferSource();
    snap.buffer = createNoiseBuffer(ctx, 0.04);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.8;
    bp.frequency.setValueAtTime(1850 * pMul, t0);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.2 * gainScale, t0);
    sg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.038);
    snap.connect(bp);
    bp.connect(sg);
    sg.connect(bus);
    snap.start(t0);
    snap.stop(t0 + 0.05);
    return;
  }

  if (kind === 'riser') {
    // Smooth filtered tension riser into hook/payoff (no harsh sawtooth buzz)
    const bus = createWarmBus(ctx, destination, 1.35, 6800);
    const dur = 0.68;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.8, t0);
    bp.frequency.setValueAtTime(280 * pMul, t0);
    bp.frequency.exponentialRampToValueAtTime(3800 * pMul, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.exponentialRampToValueAtTime(0.48 * gainScale, t0 + dur * 0.92);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(bus);
    src.start(t0);
    src.stop(t0 + dur + 0.02);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140 * pMul, t0);
    osc.frequency.exponentialRampToValueAtTime(420 * pMul, t0 + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(640, t0);
    lp.frequency.exponentialRampToValueAtTime(1900, t0 + dur);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.001, t0);
    og.gain.linearRampToValueAtTime(0.16 * gainScale, t0 + dur * 0.88);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(lp);
    lp.connect(og);
    og.connect(bus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
    return;
  }

  if (kind === 'glitch') {
    // Filtered digital tape-stutter (replaces harsh raw square-wave beeps)
    const bus = createWarmBus(ctx, destination, 1.9, 5200);
    const offsets = [0, 0.048, 0.095];
    offsets.forEach((off, idx) => {
      const burst = ctx.createBufferSource();
      burst.buffer = createNoiseBuffer(ctx, 0.045);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(3.2, t0 + off);
      bp.frequency.setValueAtTime((idx === 1 ? 2400 : idx === 2 ? 1200 : 1750) * pMul, t0 + off);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t0 + off);
      gain.gain.linearRampToValueAtTime(0.46 * gainScale, t0 + off + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.042);
      burst.connect(bp);
      bp.connect(gain);
      gain.connect(bus);
      burst.start(t0 + off);
      burst.stop(t0 + off + 0.048);

      const tone = ctx.createOscillator();
      tone.type = 'triangle';
      tone.frequency.setValueAtTime((idx === 1 ? 660 : 290 + idx * 140) * pMul, t0 + off);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.2 * gainScale, t0 + off);
      tg.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.036);
      tone.connect(tg);
      tg.connect(bus);
      tone.start(t0 + off);
      tone.stop(t0 + off + 0.042);
    });
    return;
  }

  if (kind === 'vine-boom') {
    // Deep saturated comedy punchline thud with chest-punch harmonics
    const bus = createWarmBus(ctx, destination, 2.2, 2200);
    const dur = 0.82;
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(112 * pMul, t0);
    sub.frequency.exponentialRampToValueAtTime(33, t0 + dur * 0.7);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.001, t0);
    sg.gain.linearRampToValueAtTime(0.92 * gainScale, t0 + 0.01);
    sg.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    sub.connect(sg);
    sg.connect(bus);
    sub.start(t0);
    sub.stop(t0 + dur + 0.04);

    // Subtle low-mid grit for phone speakers
    const grit = ctx.createOscillator();
    grit.type = 'triangle';
    grit.frequency.setValueAtTime(88 * pMul, t0);
    grit.frequency.exponentialRampToValueAtTime(41, t0 + 0.36);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(420, t0);
    lp.frequency.exponentialRampToValueAtTime(115, t0 + 0.36);
    const gg = ctx.createGain();
    gg.gain.setValueAtTime(0.001, t0);
    gg.gain.linearRampToValueAtTime(0.32 * gainScale, t0 + 0.01);
    gg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.4);
    grit.connect(lp);
    lp.connect(gg);
    gg.connect(bus);
    grit.start(t0);
    grit.stop(t0 + 0.42);
    return;
  }

  if (kind === 'ding') {
    // Warm crystal bell ping with subtle shimmer harmonic
    const bus = createWarmBus(ctx, destination, 1.1, 9000);
    const freqs = [1174.66 * pMul, 2349.32 * pMul, 3523.98 * pMul];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t0);
      const gain = ctx.createGain();
      const amp = idx === 0 ? 0.36 : idx === 1 ? 0.14 : 0.05;
      const decay = idx === 0 ? 0.56 : idx === 1 ? 0.28 : 0.14;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(amp * gainScale, t0 + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + decay);
      osc.connect(gain);
      gain.connect(bus);
      osc.start(t0);
      osc.stop(t0 + decay + 0.03);
    });
    return;
  }

  if (kind === 'swoosh-down') {
    const bus = createWarmBus(ctx, destination, 1.2, 6800);
    const dur = 0.3;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.4, t0);
    bp.frequency.setValueAtTime(3100 * pMul, t0);
    bp.frequency.exponentialRampToValueAtTime(210 * pMul, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.52 * gainScale, t0 + 0.045);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(bus);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
    return;
  }

  if (kind === 'shutter') {
    // Realistic dual mechanical camera shutter with body click
    const bus = createWarmBus(ctx, destination, 1.5, 7600);
    [0, 0.068].forEach((off, idx) => {
      const dur = 0.048;
      const src = ctx.createBufferSource();
      src.buffer = createNoiseBuffer(ctx, dur);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(2.0, t0 + off);
      bp.frequency.setValueAtTime((idx === 0 ? 2900 : 2050) * pMul, t0 + off);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.58 * gainScale, t0 + off);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + off + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(bus);
      src.start(t0 + off);
      src.stop(t0 + off + dur + 0.02);
    });
    return;
  }

  if (kind === 'bass-drop') {
    const bus = createWarmBus(ctx, destination, 1.9, 2600);
    const dur = 0.9;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(195 * pMul, t0);
    osc.frequency.exponentialRampToValueAtTime(29, t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.86 * gainScale, t0 + 0.018);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g);
    g.connect(bus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);

    const air = ctx.createBufferSource();
    air.buffer = createNoiseBuffer(ctx, 0.42);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400 * pMul, t0);
    lp.frequency.exponentialRampToValueAtTime(160, t0 + 0.38);
    const ag = ctx.createGain();
    ag.gain.setValueAtTime(0.28 * gainScale, t0);
    ag.gain.exponentialRampToValueAtTime(0.001, t0 + 0.4);
    air.connect(lp);
    lp.connect(ag);
    ag.connect(bus);
    air.start(t0);
    air.stop(t0 + 0.42);
    return;
  }

  if (kind === 'tick') {
    const bus = createWarmBus(ctx, destination, 1.15, 5400);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1320 * pMul, t0);
    osc.frequency.exponentialRampToValueAtTime(540 * pMul, t0 + 0.028);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.36 * gainScale, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.036);
    osc.connect(g);
    g.connect(bus);
    osc.start(t0);
    osc.stop(t0 + 0.045);
    return;
  }

  if (kind === 'record-scratch') {
    // Authentic-feeling filtered noise + muted pitch-drag vinyl stop
    const bus = createWarmBus(ctx, destination, 1.8, 4800);
    const dur = 0.26;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(780 * pMul, t0);
    osc.frequency.exponentialRampToValueAtTime(220 * pMul, t0 + 0.08);
    osc.frequency.exponentialRampToValueAtTime(860 * pMul, t0 + 0.14);
    osc.frequency.exponentialRampToValueAtTime(95, t0 + dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(2.6, t0);
    bp.frequency.setValueAtTime(1250 * pMul, t0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.36 * gainScale, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(bp);
    bp.connect(g);
    g.connect(bus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);

    const friction = ctx.createBufferSource();
    friction.buffer = createNoiseBuffer(ctx, dur);
    const fbp = ctx.createBiquadFilter();
    fbp.type = 'bandpass';
    fbp.Q.setValueAtTime(2.2, t0);
    fbp.frequency.setValueAtTime(2100 * pMul, t0);
    fbp.frequency.exponentialRampToValueAtTime(620, t0 + dur);
    const fg = ctx.createGain();
    fg.gain.setValueAtTime(0.28 * gainScale, t0);
    fg.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    friction.connect(fbp);
    fbp.connect(fg);
    fg.connect(bus);
    friction.start(t0);
    friction.stop(t0 + dur + 0.03);
  }
}

export function playLiveSfx(kind: SfxKind, volume = 0.72): void {
  const ctx = getLiveAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          triggerSfxOnContext(ctx, ctx.destination, kind, volume);
        })
        .catch(() => {});
      return;
    }
    triggerSfxOnContext(ctx, ctx.destination, kind, volume);
  } catch {
    // Ignore transient browser autoplay restrictions
  }
}

export function resolveCutSfx(
  packId: SfxPackId | undefined,
  clipIndex: number,
  isBumper: boolean
): SfxKind | null {
  if (isBumper || !packId || packId === 'none') return null;
  const pack = getSfxPackMeta(packId);
  return clipIndex === 0 ? pack.hookSfx : pack.cutSfx;
}

/**
 * Intelligent role-aware & rotating SFX picker so consecutive cuts sound dynamic
 * and tailored to hook / setup / reaction / climax instead of repeating one hit.
 */
export function resolveSmartCueSfx(
  packId: SfxPackId | undefined,
  role: CueRole | undefined,
  clipIndex: number,
  isBumper: boolean
): SfxKind | null {
  if (isBumper || !packId || packId === 'none') return null;
  if (clipIndex === 0 || role === 'hook') return resolveCutSfx(packId, 0, false);
  if (role === 'climax') return resolveClimaxSfx(packId);
  if (role === 'reaction') {
    if (packId === 'comedy') return clipIndex % 2 === 0 ? 'pop' : 'vine-boom';
    if (packId === 'cinema') return 'whoosh';
    if (packId === 'gaming') return 'glitch';
    if (packId === 'podcast') return 'ding';
    return 'pop';
  }
  if (role === 'cta') return resolveCtaSfx(packId);

  // Rotate setup/body transitions subtly so the edit never feels repetitive
  const pools: Record<SfxPackId, SfxKind[]> = {
    none: [],
    subtle: ['whoosh', 'pop', 'swoosh-down'],
    hype: ['whoosh', 'pop', 'swoosh-down'],
    cinema: ['whoosh', 'shutter', 'swoosh-down'],
    gaming: ['whoosh', 'glitch', 'pop'],
    comedy: ['pop', 'whoosh', 'tick'],
    podcast: ['tick', 'whoosh', 'pop'],
  };
  const pool = pools[packId] ?? [];
  if (pool.length === 0) return resolveCutSfx(packId, clipIndex, false);
  return pool[clipIndex % pool.length];
}

/**
 * Accent sting when the pre-bumper Promo + CTA card enters screen.
 */
export function resolveCtaSfx(packId: SfxPackId | undefined): SfxKind | null {
  if (!packId || packId === 'none') return null;
  if (packId === 'podcast' || packId === 'subtle') return 'ding';
  if (packId === 'comedy') return 'pop';
  return packId === 'cinema' || packId === 'hype' ? 'ding' : 'whoosh';
}

/**
 * Accent sting for climax/reaction cue-sheet cuts.
 */
export function resolveClimaxSfx(packId: SfxPackId | undefined): SfxKind | null {
  if (!packId || packId === 'none') return null;
  if (packId === 'comedy') return 'vine-boom';
  if (packId === 'cinema') return 'bass-drop';
  if (packId === 'podcast') return 'ding';
  if (packId === 'gaming') return 'glitch';
  return 'boom';
}
