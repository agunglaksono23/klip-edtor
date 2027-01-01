import type { SfxKind, SfxPackId } from '../types/clip';
import { getSfxPackMeta } from './viralStyles';

/**
 * Procedural Web Audio SFX synthesizer — ZERO external MP3 files,
 * ZERO CORS errors, instant 0ms playback in Preview AND baked straight into Export!
 */

let sharedCtx: AudioContext | null = null;
const bufferCache = new Map<string, AudioBuffer>();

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
  // Deterministic soft pink-ish noise
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.08 * white) / 1.08;
    data[i] = white * 0.55 + last * 1.4;
  }
  bufferCache.set(key, buf);
  return buf;
}

export function triggerSfxOnContext(
  ctx: BaseAudioContext,
  destination: AudioNode,
  kind: SfxKind,
  volume = 0.65,
  startAtSec?: number
): void {
  const gainScale = Math.max(0, Math.min(1, volume));
  if (gainScale <= 0.01) return;
  const t0 = typeof startAtSec === 'number' ? startAtSec : ctx.currentTime;

  if (kind === 'whoosh') {
    // Sweeping band-passed air transition
    const dur = 0.28;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.6, t0);
    filter.frequency.setValueAtTime(320, t0);
    filter.frequency.exponentialRampToValueAtTime(2400, t0 + dur * 0.52);
    filter.frequency.exponentialRampToValueAtTime(420, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.42 * gainScale, t0 + dur * 0.38);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
    return;
  }

  if (kind === 'boom') {
    // Sub-bass cinematic impact hit
    const dur = 0.55;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125, t0);
    osc.frequency.exponentialRampToValueAtTime(34, t0 + dur * 0.85);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.62 * gainScale, t0 + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);

    // Subtle crisp punch transient
    const click = ctx.createBufferSource();
    click.buffer = createNoiseBuffer(ctx, 0.09);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, t0);
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.28 * gainScale, t0);
    cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
    click.connect(lp);
    lp.connect(cg);
    cg.connect(destination);
    click.start(t0);
    click.stop(t0 + 0.1);
    return;
  }

  if (kind === 'flash') {
    // Crisp Indonesian film camera-flash shutter hit + airy tail
    const dur = 0.2;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2200, t0);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.36 * gainScale, t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);

    // High camera whine blip
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1600, t0);
    osc.frequency.exponentialRampToValueAtTime(480, t0 + 0.08);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.14 * gainScale, t0);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.08);
    osc.connect(og);
    og.connect(destination);
    osc.start(t0);
    osc.stop(t0 + 0.09);
    return;
  }

  if (kind === 'pop') {
    // Clean modern UI / caption bubble pop
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(290, t0);
    osc.frequency.exponentialRampToValueAtTime(760, t0 + 0.055);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.42 * gainScale, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.085);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(t0);
    osc.stop(t0 + 0.095);
    return;
  }

  if (kind === 'riser') {
    // Tension riser into hook payoff
    const dur = 0.65;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(2.5, t0);
    bp.frequency.setValueAtTime(260, t0);
    bp.frequency.exponentialRampToValueAtTime(4200, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.exponentialRampToValueAtTime(0.32 * gainScale, t0 + dur * 0.9);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t0);
    osc.frequency.exponentialRampToValueAtTime(420, t0 + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(750, t0);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.001, t0);
    og.gain.linearRampToValueAtTime(0.08 * gainScale, t0 + dur * 0.85);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(lp);
    lp.connect(og);
    og.connect(destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
    return;
  }

  if (kind === 'glitch') {
    // Triple digital stutter for gaming cuts
    const offsets = [0, 0.055, 0.11];
    offsets.forEach((off, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(idx === 1 ? 880 : 320 + idx * 190, t0 + off);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.16 * gainScale, t0 + off);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.04);
      osc.connect(gain);
      gain.connect(destination);
      osc.start(t0 + off);
      osc.stop(t0 + off + 0.045);
    });
    return;
  }
}

export function playLiveSfx(kind: SfxKind, volume = 0.65): void {
  const ctx = getLiveAudioContext();
  if (!ctx) return;
  try {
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
