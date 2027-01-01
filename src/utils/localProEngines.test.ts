import test from 'node:test';
import assert from 'node:assert/strict';
import { detectBeatsFromEnvelope, snapClipsToBeats } from './beatDetector';
import { scoreFrameQuality, scoreHighlightWindows, scoreHookText } from './localSmartAnalyzer';
import { computeWeightedSubjectCentroid } from './faceTracker';
import type { TimelineClip } from '../types/clip';

test('detectBeatsFromEnvelope detects periodic 120 BPM beats accurately and ignores silence', () => {
  const frameDur = 0.02; // 50 Hz
  const env: number[] = [];
  for (let i = 0; i < 400; i++) {
    // Beat spike every 25 frames (0.50s => 120 BPM)
    const phase = i % 25;
    env.push(phase === 0 ? 0.9 : phase === 1 ? 0.45 : 0.08);
  }
  const res = detectBeatsFromEnvelope(env, frameDur);
  assert.ok(res.beats.length >= 10);
  assert.ok(res.bpm >= 115 && res.bpm <= 125, `Expected ~120 BPM, got ${res.bpm}`);
  assert.ok(res.confidence >= 0.7);

  const silent = detectBeatsFromEnvelope(new Array(200).fill(0), frameDur);
  assert.equal(silent.beats.length, 0);
  assert.equal(silent.bpm, 0);
});

test('snapClipsToBeats aligns non-bumper clip cuts to nearby beats and leaves bumpers intact', () => {
  const clips: TimelineClip[] = [
    {
      id: 'c1',
      assetId: 'a1',
      title: 'Clip 1',
      category: 'hook',
      startTime: 0,
      endTime: 3.35, // close to beat at 3.0s
      fitMode: 'fill',
      focusX: 0.5,
      focusY: 0.4,
      zoom: 1,
      speed: 1,
      volume: 1,
    },
    {
      id: 'c2',
      assetId: 'a2',
      title: 'Bumper',
      category: 'bumper',
      startTime: 0,
      endTime: 4,
      fitMode: 'fill',
      focusX: 0.5,
      focusY: 0.5,
      zoom: 1,
      speed: 1,
      volume: 1,
    },
  ];
  const beats = [1, 2, 3, 4, 5, 6, 7];
  const out = snapClipsToBeats(clips, beats, 0, 1.2, 0.85);
  assert.equal(out.snappedCount, 1);
  assert.equal(out.clips[0].endTime, 3);
  assert.equal(out.clips[1].endTime, 4); // bumper untouched
});

test('scoreHookText rewards punchy hooks and penalizes slow greetings and clichés', () => {
  const strong = scoreHookText('Jangan skip! 3 fakta rahasia yang bikin semua kaget?');
  const indonesianTrigger = scoreHookText('Detik ketahuan langsung plot twist kacau banget!');
  const cliche = scoreHookText('Momen seru behind the scenes wajib tonton sekarang');
  const weak = scoreHookText('Halo guys selamat malam di video ini kita akan membahas tentang sesuatu yang cukup panjang sekali');
  assert.ok(strong.score >= 80, `Expected strong hook >= 80, got ${strong.score}`);
  assert.equal(strong.label, 'Kuat');
  assert.ok(indonesianTrigger.score >= 80, `Expected Indonesian trigger hook >= 80, got ${indonesianTrigger.score}`);
  assert.ok(cliche.score < indonesianTrigger.score - 20, `Expected cliché (${cliche.score}) heavily penalized vs trigger (${indonesianTrigger.score})`);
  assert.ok(weak.score < 56, `Expected weak hook < 56, got ${weak.score}`);
  assert.equal(weak.label, 'Lemah');
});

test('scoreHighlightWindows finds top non-overlapping peaks sorted chronologically', () => {
  const rms: number[] = new Array(300).fill(0.05); // 30s at 0.1s/frame
  // Peak 1 around 5s..9s
  for (let i = 50; i < 90; i++) rms[i] = i % 2 === 0 ? 0.85 : 0.35;
  // Peak 2 around 20s..24s
  for (let i = 200; i < 240; i++) rms[i] = i % 2 === 0 ? 0.95 : 0.4;

  const peaks = scoreHighlightWindows(rms, 0.1, { windowSec: 5, count: 2, minGapSec: 2 });
  assert.equal(peaks.length, 2);
  assert.ok(peaks[0].start < peaks[1].start);
  assert.ok(peaks[0].start >= 3 && peaks[0].start <= 7);
  assert.ok(peaks[1].start >= 18 && peaks[1].start <= 22);
});

test('scoreFrameQuality prefers crisp well-exposed frames over black or flat frames', () => {
  const w = 16;
  const h = 16;
  const black = new Uint8ClampedArray(w * h * 4).fill(0);
  const flat = new Uint8ClampedArray(w * h * 4);
  const sharp = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      flat[idx] = flat[idx + 1] = flat[idx + 2] = 128;
      flat[idx + 3] = 255;
      const v = (x + y) % 2 === 0 ? 70 : 185;
      sharp[idx] = sharp[idx + 1] = sharp[idx + 2] = v;
      sharp[idx + 3] = 255;
    }
  }
  const sBlack = scoreFrameQuality(black, w, h);
  const sFlat = scoreFrameQuality(flat, w, h);
  const sSharp = scoreFrameQuality(sharp, w, h);
  assert.ok(sSharp > sFlat && sSharp > sBlack);
  assert.equal(sFlat, 0);
});

test('computeWeightedSubjectCentroid tracks warm skin-tone speaker region accurately', () => {
  const w = 20;
  const h = 20;
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Cool dark background everywhere
      buf[idx] = 25;
      buf[idx + 1] = 35;
      buf[idx + 2] = 65;
      buf[idx + 3] = 255;
      // Speaker face patch on the right side (x in 13..18, y in 4..10)
      if (x >= 13 && x <= 18 && y >= 4 && y <= 10) {
        buf[idx] = 215;
        buf[idx + 1] = 160;
        buf[idx + 2] = 125;
      }
    }
  }
  const res = computeWeightedSubjectCentroid(buf, w, h);
  assert.ok(res.x > 0.65, `Expected speaker centroid on right (>0.65), got ${res.x}`);
  assert.ok(res.y < 0.55, `Expected speaker centroid upper-mid (<0.55), got ${res.y}`);
  assert.ok(res.confidence >= 0.4);
});
