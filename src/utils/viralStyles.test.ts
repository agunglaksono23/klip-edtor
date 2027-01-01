import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COLOR_GRADE_LIST,
  computeBgmDuckMultiplier,
  computeColorFilterString,
  computeHookEntrance,
  computeTransitionFrameFx,
  describeViralStyle,
  directionToProjectPatch,
  getRecommendedPresetForMode,
  presetToProjectPatch,
  sanitizeAiEditDirection,
  SFX_PACK_LIST,
  TRANSITION_LIST,
  VIRAL_STYLE_PRESETS,
} from './viralStyles';
import { resolveClimaxSfx, resolveCtaSfx, resolveCutSfx } from './sfxEngine';
import type { SequenceProject } from '../types/clip';

describe('viralStyles & pro FX engine', () => {
  it('defines 6 complete viral style presets with valid colors, grades, transitions & SFX packs', () => {
    assert.equal(VIRAL_STYLE_PRESETS.length, 6);
    const validGrades = new Set(COLOR_GRADE_LIST.map((g) => g.id));
    const validTrans = new Set(TRANSITION_LIST.map((t) => t.id));
    const validSfx = new Set(SFX_PACK_LIST.map((p) => p.id));

    for (const preset of VIRAL_STYLE_PRESETS) {
      assert.match(preset.accentColor, /^#[0-9a-fA-F]{6}$/);
      assert.match(preset.progressBarColor, /^#[0-9a-fA-F]{6}$/);
      assert.ok(validGrades.has(preset.colorGrade), `invalid grade: ${preset.colorGrade}`);
      assert.ok(validTrans.has(preset.transitionStyle), `invalid trans: ${preset.transitionStyle}`);
      assert.ok(validSfx.has(preset.sfxPack), `invalid sfx: ${preset.sfxPack}`);
      assert.ok(preset.vignetteIntensity >= 0 && preset.vignetteIntensity <= 0.6);
      assert.ok(preset.recommendedZoom >= 1 && preset.recommendedZoom <= 1.25);
    }
  });

  it('maps clipping modes to appropriate recommended presets', () => {
    assert.equal(getRecommendedPresetForMode('film').id, 'cinema-film');
    assert.equal(getRecommendedPresetForMode('podcast').id, 'hormozi');
    assert.equal(getRecommendedPresetForMode('gaming').id, 'gaming-hype');
    assert.equal(getRecommendedPresetForMode('affiliate').id, 'ugc-affiliate');
    assert.equal(getRecommendedPresetForMode('universal').id, 'clean-editorial');
  });

  it('computes transition envelopes and suppresses all FX on bumper clips', () => {
    const fw = computeTransitionFrameFx('flash-white', 0.02, 1, false, false);
    assert.ok(fw.flashWhiteAlpha > 0.5);

    const fb = computeTransitionFrameFx('flash-black', 0.02, 1, false, false);
    assert.ok(fb.flashBlackAlpha > 0.5);

    const wz = computeTransitionFrameFx('whip-zoom', 0.02, 1, false, false);
    assert.ok(wz.zoomBoost > 1.1);

    const gl = computeTransitionFrameFx('glitch-rgb', 0.05, 1, true, false);
    assert.ok(gl.glitchStrength > 0.5);
    assert.ok(Math.abs(gl.shakeX) > 0 || Math.abs(gl.shakeY) > 0);

    // Settled after 0.35s
    const settled = computeTransitionFrameFx('flash-white', 0.5, 1, true, false);
    assert.equal(settled.flashWhiteAlpha, 0);
    assert.equal(settled.zoomBoost, 1);
    assert.equal(settled.shakeX, 0);

    // Bumper clip stays 100% clean
    const bumperFx = computeTransitionFrameFx('glitch-rgb', 0.02, 2, true, true);
    assert.equal(bumperFx.flashWhiteAlpha, 0);
    assert.equal(bumperFx.flashBlackAlpha, 0);
    assert.equal(bumperFx.glitchStrength, 0);
    assert.equal(bumperFx.zoomBoost, 1);
    assert.equal(bumperFx.shakeX, 0);
  });

  it('animates kinetic hook entrance smoothly and settles at 1.0 scale & opacity', () => {
    const start = computeHookEntrance(0);
    assert.ok(start.scale < 0.9);
    assert.equal(start.opacity, 0);

    const mid = computeHookEntrance(0.14);
    assert.ok(mid.opacity > 0.8);

    const end = computeHookEntrance(0.4);
    assert.deepEqual(end, { scale: 1, opacity: 1, offsetY: 0 });
  });

  it('ducks BGM under body clips, swells on bumper, and skips SFX on bumper', () => {
    assert.equal(computeBgmDuckMultiplier(true, false), 0.48);
    assert.equal(computeBgmDuckMultiplier(true, true), 1);
    assert.equal(computeBgmDuckMultiplier(false, false), 1);

    assert.equal(resolveCutSfx('cinema', 0, false), 'boom');
    assert.equal(resolveCutSfx('cinema', 1, false), 'shutter');
    assert.equal(resolveCutSfx('comedy', 0, false), 'record-scratch');
    assert.equal(resolveCutSfx('comedy', 1, false), 'vine-boom');
    assert.equal(resolveCutSfx('podcast', 0, false), 'ding');
    assert.equal(resolveCutSfx('podcast', 1, false), 'tick');
    assert.equal(resolveCutSfx('cinema', 2, true), null);
    assert.equal(resolveCutSfx('none', 0, false), null);
    assert.equal(resolveCtaSfx('cinema'), 'ding');
    assert.equal(resolveCtaSfx('hype'), 'ding');
    assert.equal(resolveCtaSfx('comedy'), 'pop');
    assert.equal(resolveCtaSfx('podcast'), 'ding');
    assert.equal(resolveCtaSfx('subtle'), 'ding');
    assert.equal(resolveCtaSfx('none'), null);
    assert.equal(resolveClimaxSfx('comedy'), 'vine-boom');
    assert.equal(resolveClimaxSfx('cinema'), 'bass-drop');
    assert.equal(resolveClimaxSfx('podcast'), 'ding');
    assert.equal(resolveClimaxSfx('gaming'), 'glitch');
    assert.equal(resolveClimaxSfx('none'), null);
  });

  it('computes new slide-left, film-burn, zoom-blur transitions and fine color filters', () => {
    const sl = computeTransitionFrameFx('slide-left', 0.02, 1, false, false);
    assert.ok(sl.slideX > 0.1, `Expected positive slideX, got ${sl.slideX}`);

    const burn = computeTransitionFrameFx('film-burn', 0.04, 1, false, false);
    assert.ok(burn.filmBurnAlpha > 0.3, `Expected warm filmBurnAlpha, got ${burn.filmBurnAlpha}`);

    const zb = computeTransitionFrameFx('zoom-blur', 0.02, 1, false, false);
    assert.ok(zb.zoomBoost > 1.08, `Expected zoomBoost > 1.08, got ${zb.zoomBoost}`);

    const combined = computeColorFilterString('cinema', 1.12, 1.15, 0.9);
    assert.match(combined, /brightness\(1\.12\)/);
    assert.match(combined, /contrast\(1\.15\)/);
    assert.match(combined, /saturate\(0\.90\)/);
    assert.equal(computeColorFilterString('none', 1, 1, 1), 'none');
  });

  it('sanitizes and clamps partial or out-of-range AI editDirection safely', () => {
    const dir = sanitizeAiEditDirection(
      {
        viralStylePreset: 'drama-noir',
        colorGrade: 'invalid-grade',
        sfxVolume: 9.9,
        vignetteIntensity: -2,
        punchZoom: 3.5,
        hookDurationSec: 99,
        progressBarColor: 'not-a-hex',
        directorNote: 'Horor gelap: pakai Noir + Flash Hitam + Boom.',
      },
      'film'
    );
    assert.equal(dir.viralStylePreset, 'drama-noir');
    assert.equal(dir.colorGrade, 'noir-drama');
    assert.equal(dir.sfxVolume, 0.95);
    assert.equal(dir.vignetteIntensity, 0);
    assert.equal(dir.punchZoom, 1.18);
    assert.equal(dir.hookDurationSec, 5.5);
    assert.equal(dir.progressBarColor, '#EF4444');

    const patch = directionToProjectPatch(dir);
    assert.equal(patch.aiDirectorNote, 'Horor gelap: pakai Noir + Flash Hitam + Boom.');
    assert.equal(patch.transitionStyle, 'flash-black');
    assert.equal(patch.letterboxBars, true);

    const summary = describeViralStyle({
      ...presetToProjectPatch(getRecommendedPresetForMode('film')),
    } as SequenceProject);
    assert.match(summary, /Sinematik/);
    assert.match(summary, /Flash Putih/);
  });
});
