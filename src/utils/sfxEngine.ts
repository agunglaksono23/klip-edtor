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
  startAtSec?: number
): void {
  const gainScale = Math.max(0, Math.min(1, volume));
  if (gainScale <= 0.01) return;
  const t0 = typeof startAtSec === 'number' ? startAtSec : ctx.currentTime;

  if (kind === 'whoosh') {
    // Layered low-mid body + sweeping airy transition audible over film dialogue/BGM
    const dur = 0.36;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.3, t0);
    filter.frequency.setValueAtTime(280, t0);
    filter.frequency.exponentialRampToValueAtTime(2600, t0 + dur * 0.48);
    filter.frequency.exponentialRampToValueAtTime(360, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.68 * gainScale, t0 + dur * 0.34);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.03);

    // Subtle sub-air movement so phone speakers still feel the cut
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(190, t0);
    sub.frequency.exponentialRampToValueAtTime(68, t0 + 0.22);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.001, t0);
    sg.gain.linearRampToValueAtTime(0.24 * gainScale, t0 + 0.05);
    sg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
    sub.connect(sg);
    sg.connect(destination);
    sub.start(t0);
    sub.stop(t0 + 0.26);
    return;
  }

  if (kind === 'boom') {
    // Deep cinematic trailer impact hit with audible mid-bass punch on laptop/phone speakers
    const dur = 0.68;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, t0);
    osc.frequency.exponentialRampToValueAtTime(36, t0 + dur * 0.85);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.86 * gainScale, t0 + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);

    // Harmonic mid punch so small speakers still cut through soundtrack
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(220, t0);
    body.frequency.exponentialRampToValueAtTime(72, t0 + 0.24);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.001, t0);
    bg.gain.linearRampToValueAtTime(0.32 * gainScale, t0 + 0.01);
    bg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.26);
    body.connect(bg);
    bg.connect(destination);
    body.start(t0);
    body.stop(t0 + 0.28);

    // Crisp transient thump
    const click = ctx.createBufferSource();
    click.buffer = createNoiseBuffer(ctx, 0.14);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, t0);
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.45 * gainScale, t0);
    cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
    click.connect(lp);
    lp.connect(cg);
    cg.connect(destination);
    click.start(t0);
    click.stop(t0 + 0.16);
    return;
  }

  if (kind === 'flash') {
    // Crisp camera-shutter flash hit + subtle low thud so it cuts through film beds
    const dur = 0.28;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1800, t0);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.62 * gainScale, t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1750, t0);
    osc.frequency.exponentialRampToValueAtTime(420, t0 + 0.11);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.28 * gainScale, t0);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.12);
    osc.connect(og);
    og.connect(destination);
    osc.start(t0);
    osc.stop(t0 + 0.13);

    const punch = ctx.createOscillator();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(140, t0);
    punch.frequency.exponentialRampToValueAtTime(52, t0 + 0.16);
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(0.38 * gainScale, t0);
    pg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
    punch.connect(pg);
    pg.connect(destination);
    punch.start(t0);
    punch.stop(t0 + 0.2);
    return;
  }

  if (kind === 'pop') {
    // Punchy dual-harmonic modern pop/reveal accent
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, t0);
    osc.frequency.exponentialRampToValueAtTime(840, t0 + 0.065);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.64 * gainScale, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.12);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(t0);
    osc.stop(t0 + 0.14);

    const snap = ctx.createBufferSource();
    snap.buffer = createNoiseBuffer(ctx, 0.045);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1900, t0);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.28 * gainScale, t0);
    sg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.045);
    snap.connect(bp);
    bp.connect(sg);
    sg.connect(destination);
    snap.start(t0);
    snap.stop(t0 + 0.06);
    return;
  }

  if (kind === 'riser') {
    // Full tension riser into hook payoff
    const dur = 0.72;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(2.0, t0);
    bp.frequency.setValueAtTime(260, t0);
    bp.frequency.exponentialRampToValueAtTime(4400, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.exponentialRampToValueAtTime(0.52 * gainScale, t0 + dur * 0.9);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t0);
    osc.frequency.exponentialRampToValueAtTime(440, t0 + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(880, t0);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.001, t0);
    og.gain.linearRampToValueAtTime(0.18 * gainScale, t0 + dur * 0.85);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(lp);
    lp.connect(og);
    og.connect(destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
    return;
  }

  if (kind === 'glitch') {
    // Crisp triple digital stutter for gaming cuts
    const offsets = [0, 0.055, 0.11];
    offsets.forEach((off, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(idx === 1 ? 880 : 320 + idx * 190, t0 + off);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.32 * gainScale, t0 + off);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.048);
      osc.connect(gain);
      gain.connect(destination);
      osc.start(t0 + off);
      osc.stop(t0 + off + 0.055);
    });
    return;
  }

  if (kind === 'vine-boom') {
    // Iconic deep punchline/reaction bass thud with slight saturated harmonic growl
    const dur = 0.85;
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(118, t0);
    sub.frequency.exponentialRampToValueAtTime(34, t0 + dur * 0.72);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.001, t0);
    sg.gain.linearRampToValueAtTime(0.95 * gainScale, t0 + 0.012);
    sg.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    sub.connect(sg);
    sg.connect(destination);
    sub.start(t0);
    sub.stop(t0 + dur + 0.04);

    const grit = ctx.createOscillator();
    grit.type = 'sawtooth';
    grit.frequency.setValueAtTime(92, t0);
    grit.frequency.exponentialRampToValueAtTime(42, t0 + 0.38);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(460, t0);
    lp.frequency.exponentialRampToValueAtTime(120, t0 + 0.38);
    const gg = ctx.createGain();
    gg.gain.setValueAtTime(0.001, t0);
    gg.gain.linearRampToValueAtTime(0.28 * gainScale, t0 + 0.01);
    gg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
    grit.connect(lp);
    lp.connect(gg);
    gg.connect(destination);
    grit.start(t0);
    grit.stop(t0 + 0.45);
    return;
  }

  if (kind === 'ding') {
    // Bright crystal bell ping for tips, stats, reveals, and CTA highlights
    const freqs = [1318.5, 2637];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t0);
      const gain = ctx.createGain();
      const amp = idx === 0 ? 0.42 : 0.16;
      const decay = idx === 0 ? 0.58 : 0.3;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(amp * gainScale, t0 + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + decay);
      osc.connect(gain);
      gain.connect(destination);
      osc.start(t0);
      osc.stop(t0 + decay + 0.03);
    });
    return;
  }

  if (kind === 'swoosh-down') {
    // Reverse downward exit sweep for transitions & zoom-outs
    const dur = 0.32;
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.5, t0);
    bp.frequency.setValueAtTime(3400, t0);
    bp.frequency.exponentialRampToValueAtTime(220, t0 + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.58 * gainScale, t0 + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(destination);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
    return;
  }

  if (kind === 'shutter') {
    // Dual mechanical camera shutter snap for freeze-frame / photo reveal
    [0, 0.07].forEach((off, idx) => {
      const dur = 0.055;
      const src = ctx.createBufferSource();
      src.buffer = createNoiseBuffer(ctx, dur);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(2.2, t0 + off);
      bp.frequency.setValueAtTime(idx === 0 ? 3100 : 2200, t0 + off);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.65 * gainScale, t0 + off);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + off + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(destination);
      src.start(t0 + off);
      src.stop(t0 + off + dur + 0.02);
    });
    return;
  }

  if (kind === 'bass-drop') {
    // Dramatic sub-bass drop for plot twist or climax payoff
    const dur = 0.92;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210, t0);
    osc.frequency.exponentialRampToValueAtTime(28, t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.88 * gainScale, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g);
    g.connect(destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);

    const air = ctx.createBufferSource();
    air.buffer = createNoiseBuffer(ctx, 0.4);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1600, t0);
    lp.frequency.exponentialRampToValueAtTime(180, t0 + 0.38);
    const ag = ctx.createGain();
    ag.gain.setValueAtTime(0.32 * gainScale, t0);
    ag.gain.exponentialRampToValueAtTime(0.001, t0 + 0.4);
    air.connect(lp);
    lp.connect(ag);
    ag.connect(destination);
    air.start(t0);
    air.stop(t0 + 0.42);
    return;
  }

  if (kind === 'tick') {
    // Crisp wooden/UI micro-tick for podcast emphasis and list counters
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1450, t0);
    osc.frequency.exponentialRampToValueAtTime(620, t0 + 0.032);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45 * gainScale, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.04);
    osc.connect(g);
    g.connect(destination);
    osc.start(t0);
    osc.stop(t0 + 0.05);
    return;
  }

  if (kind === 'record-scratch') {
    // Classic vinyl stop/scratch sound for comedy plot-twist freeze cuts
    const dur = 0.28;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(860, t0);
    osc.frequency.exponentialRampToValueAtTime(240, t0 + 0.09);
    osc.frequency.exponentialRampToValueAtTime(1020, t0 + 0.16);
    osc.frequency.exponentialRampToValueAtTime(110, t0 + dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(3.2, t0);
    bp.frequency.setValueAtTime(1400, t0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.42 * gainScale, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(bp);
    bp.connect(g);
    g.connect(destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
    return;
  }
}

export function playLiveSfx(kind: SfxKind, volume = 0.72): void {
  const ctx = getLiveAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      // Wait for browser unlock before triggering short 120-680ms SFX so sound isn't dropped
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
