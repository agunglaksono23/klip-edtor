import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMaterialReadiness,
  applyAutoPunchZoom,
  autoBuildSequenceFromBrief,
  buildSequenceSlots,
  calculateCpmEarnings,
  composeFullCaption,
  ensureHookContainsBriefKeyword,
  formatSrtTime,
  formatTime,
  generateSrtContent,
  getCanvasDimensions,
  getHookDurationRatio,
  getSequenceDuration,
  inferAssetCategory,
  parseRawBriefText,
  resolveClipAtSequenceTime,
  resolvePreBumperCtaWindow,
  runPreExportQualityChecks,
  shouldWarnHeavyFile,
  validateProjectAgainstBrief,
} from './briefEngine';
import type { CampaignBrief, MediaAsset, SequenceProject, TimelineClip } from '../types/clip';

const masaIndahBrief: CampaignBrief = {
  id: 'brief-masa-indah',
  title: 'Masa Indah Lainnya - Reaksi dan testimoni',
  version: 'v2',
  mode: 'film',
  createdDate: '14 Dec 2026',
  platform: 'Campaign Clipping',
  allowedPlatforms: ['TikTok', 'Instagram'],
  objective: 'Mixing reaksi & testimoni dengan trailer/bloopers/lagu + bumper ending wajib.',
  rawBrief: 'Durasi 10 – 120 detik. Maksimal hook 40%. Wajib #MasaIndahLainnya.',
  aspectRatio: '9:16',
  minDuration: 10,
  maxDuration: 120,
  maxHookPercent: 40,
  requireReactionFootage: true,
  requireMixingAsset: true,
  requireBumperEnding: true,
  bumperLabel: 'Bumper 14 Januari 2027 + Coklat Dilan Matcha Cream',
  requiredHashtags: ['#MasaIndahLainnya', '#filmmasaindahlainnya', '#kontenfcmasaindah'],
  requiredCta: 'Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop',
  optionalScreenLabel: 'Masa Indah Lainnya · 14 Januari 2027 di Bioskop',
  bannedWords: ['falcon', 'remake', 'hoaks', 'sara'],
  narratives: [],
  recommendedHooks: [],
  castList: [],
  materialSlots: [],
  defaultCaptionStyle: 'bold-pop',
};

const baseClips: TimelineClip[] = [
  {
    id: 'c1',
    assetId: 'a1',
    title: 'Hook Podcast',
    category: 'hook',
    startTime: 0,
    endTime: 6,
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
    title: 'Reaksi Penonton 1',
    category: 'reaksi',
    startTime: 2,
    endTime: 18,
    fitMode: 'fill',
    focusX: 0.5,
    focusY: 0.4,
    zoom: 1,
    speed: 1,
    volume: 1,
  },
  {
    id: 'c3',
    assetId: 'a3',
    title: 'Trailer Scene',
    category: 'trailer',
    startTime: 5,
    endTime: 15,
    fitMode: 'fit-blur',
    focusX: 0.5,
    focusY: 0.4,
    zoom: 1,
    speed: 1,
    volume: 1,
  },
  {
    id: 'c4',
    assetId: 'a4',
    title: 'Bumper Ending',
    category: 'bumper',
    startTime: 0,
    endTime: 5,
    fitMode: 'fill',
    focusX: 0.5,
    focusY: 0.5,
    zoom: 1,
    speed: 1,
    volume: 1,
  },
];

const baseProject: SequenceProject = {
  id: 'proj-1',
  title: 'Klip Reaksi 1',
  briefId: masaIndahBrief.id,
  aspectRatio: '9:16',
  clips: baseClips,
  bgmAssetId: null,
  bgmVolume: 0.35,
  bgmStartOffset: 0,
  subtitles: [
    { id: 's1', start: 0, end: 5, text: 'Chemistry Tora dan Vino bikin ngakak', highlightWord: 'Chemistry' },
  ],
  captionStyle: 'bold-pop',
  subtitlePositionY: 0.72,
  hookText: 'Tora Sudiro dan Vino G. Bastian satu film lagi',
  hookStyle: 'glass',
  showHookBanner: true,
  hookDurationSec: 4,
  persistentLabel: 'Masa Indah Lainnya · 14 Januari 2027 di Bioskop',
  showPersistentLabel: true,
  ctaBannerText: 'Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop',
  showCtaEndCard: false,
  ctaEndDurationSec: 3,
  suppressOverlaysOnBumper: true,
  watermarkText: '',
  caption: 'Film yang bikin ketawa sekaligus terharu! Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop.',
  hashtags: ['#MasaIndahLainnya', '#filmmasaindahlainnya', '#kontenfcmasaindah'],
  selectedNarrative: '',
  createdAt: 0,
};

test('inferAssetCategory detects real Masa Indah asset names accurately', () => {
  assert.equal(inferAssetCategory('BUMPER_ENDING_MATCHA_14JAN.mp4', 'video'), 'bumper');
  assert.equal(inferAssetCategory('Reaksi_Penonton_01.mp4', 'video'), 'reaksi');
  assert.equal(inferAssetCategory('Bloopers_Tora_Vino.mov', 'video'), 'bloopers');
  assert.equal(inferAssetCategory('Trailer_Official.mp4', 'video'), 'trailer');
  assert.equal(inferAssetCategory('LAGU_MINGSE_NUCA.mp3', 'audio'), 'music');
  assert.equal(inferAssetCategory('Hook_Podcast_Clip.mp4', 'video'), 'hook');
});

test('sequence duration, slots, and source time resolution work accurately', () => {
  assert.equal(getSequenceDuration(baseClips), 37);
  const slots = buildSequenceSlots(baseClips);
  assert.equal(slots[1].seqStart, 6);
  assert.equal(slots[1].seqEnd, 22);

  const resolved = resolveClipAtSequenceTime(baseClips, 10);
  assert.equal(resolved?.slot.clip.id, 'c2');
  assert.equal(resolved?.sourceTime, 6); // startTime 2 + offset 4
});

test('hook duration ratio accurately flags >40% violations', () => {
  assert.equal(Math.round(getHookDurationRatio(baseClips)), 16);
  const tooLongHook: TimelineClip[] = [
    { ...baseClips[0], endTime: 25 },
    baseClips[1],
    baseClips[3],
  ];
  const check = validateProjectAgainstBrief({ ...baseProject, clips: tooLongHook }, masaIndahBrief);
  assert.equal(check.checks.find((c) => c.id === 'hook-ratio')?.passed, false);
});

test('validateProjectAgainstBrief passes compliant Masa Indah sequence', () => {
  const result = validateProjectAgainstBrief(baseProject, masaIndahBrief);
  assert.equal(result.ready, true);
  assert.equal(result.passedCount, result.totalCount);
});

test('validateProjectAgainstBrief catches missing bumper-last, falcon tag, and remake mention', () => {
  const reordered = [baseClips[3], baseClips[1], baseClips[2]]; // bumper NOT last
  const badProject: SequenceProject = {
    ...baseProject,
    clips: reordered,
    caption: 'Film remake keren dari @falcon #MasaIndahLainnya',
    hashtags: ['#MasaIndahLainnya'],
  };
  const result = validateProjectAgainstBrief(badProject, masaIndahBrief);
  assert.equal(result.ready, false);
  assert.equal(result.checks.find((c) => c.id === 'bumper')?.passed, false);
  assert.equal(result.checks.find((c) => c.id === 'banned')?.passed, false);
  assert.equal(result.checks.find((c) => c.id === 'hashtags')?.passed, false);
});

test('parseRawBriefText extracts real Masa Indah rules from pasted text', () => {
  const parsed = parseRawBriefText(
    `Durasi Hook di luar materi maximal 40% dari durasi video
Durasi video 10 – 120 detik
Akhir video gunakan Bumper ending tanggal tayang
WAJIB memakai footage Reaksi dan Testimoni penonton
CTA di akhir video: “Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop”
Dilarang tag/mention akun Falcon
Dilarang memakai headline atau narasi bahwa film ini adalah remake
Platform yang diperbolehkan
TikTok
Instagram
#MasaIndahLainnya #filmmasaindahlainnya #kontenfcmasaindah`
  );
  assert.equal(parsed.minDuration, 10);
  assert.equal(parsed.maxDuration, 120);
  assert.equal(parsed.maxHookPercent, 40);
  assert.equal(parsed.requireBumperEnding, true);
  assert.equal(parsed.requireReactionFootage, true);
  assert.equal(parsed.requiredCta, 'Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop');
  assert.deepEqual(parsed.allowedPlatforms, ['TikTok', 'Instagram']);
  assert.ok(parsed.bannedWords?.includes('falcon'));
  assert.ok(parsed.bannedWords?.includes('remake'));
  assert.equal(parsed.requiredHashtags?.length, 3);
});

test('time, SRT, caption, and CPM helpers remain accurate', () => {
  assert.equal(formatTime(65.4), '01:05.4');
  assert.equal(formatSrtTime(12.5), '00:00:12,500');
  assert.match(generateSrtContent(baseProject.subtitles, 37), /00:00:00,000 --> 00:00:05,000/);
  assert.equal(composeFullCaption('Halo #A', ['#A', '#B']), 'Halo #A\n\n#B');
  const cpm = calculateCpmEarnings(20000, 5000, 5000, 500000);
  assert.equal(cpm.cappedEarnings, 100000);
});

test('universal clipping mode does not require film bumper or reaction footage', () => {
  const universalBrief: CampaignBrief = {
    ...masaIndahBrief,
    id: 'preset-universal',
    mode: 'universal',
    minDuration: 5,
    maxDuration: 180,
    maxHookPercent: 0,
    requireReactionFootage: false,
    requireMixingAsset: false,
    requireBumperEnding: false,
    requiredHashtags: [],
    requiredCta: '',
    bannedWords: [],
  };
  const podcastClipOnly: SequenceProject = {
    ...baseProject,
    clips: [
      {
        ...baseClips[1],
        category: 'trailer',
        title: 'Podcast Ep 1',
      },
    ],
    caption: '',
    hashtags: [],
  };
  const res = validateProjectAgainstBrief(podcastClipOnly, universalBrief);
  assert.equal(res.ready, true);
  assert.equal(res.checks.find((c) => c.id === 'bumper'), undefined);
  assert.equal(res.checks.find((c) => c.id === 'reaksi'), undefined);
});

const makeAsset = (
  id: string,
  name: string,
  category: MediaAsset['category'],
  duration: number,
  kind: 'video' | 'audio' = 'video'
): MediaAsset => ({
  id,
  name,
  category,
  kind,
  objectUrl: `blob:test-${id}`,
  file: {} as File,
  duration,
  sizeBytes: 1024,
  width: kind === 'video' ? 1080 : undefined,
  height: kind === 'video' ? 1920 : undefined,
  createdAt: 0,
});

test('parseRawBriefText auto-generates materialSlots for missing-material detection', () => {
  const parsed = parseRawBriefText(
    `Kampanye Film Baru
Wajib gunakan footage Reaksi dan Testimoni penonton dimixing dengan Trailer dan Bloopers.
Akhir video gunakan Bumper ending tanggal tayang.
Durasi 10 - 90 detik.`
  );
  assert.ok(parsed.materialSlots && parsed.materialSlots.length >= 3);
  assert.equal(parsed.materialSlots?.find((s) => s.category === 'reaksi')?.required, true);
  assert.equal(parsed.materialSlots?.find((s) => s.category === 'bumper')?.required, true);
  assert.equal(parsed.mode, 'film');
});

test('analyzeMaterialReadiness blocks auto-edit until all required brief materials are uploaded', () => {
  const briefWithSlots: CampaignBrief = {
    ...masaIndahBrief,
    materialSlots: [
      { category: 'reaksi', label: 'Reaksi dan testimoni', required: true },
      { category: 'bumper', label: 'Bumper WAJIB ENDING', required: true },
      { category: 'trailer', label: 'Trailer', required: false },
    ],
  };

  // Only trailer uploaded -> missing reaksi, bumper
  const partial = analyzeMaterialReadiness(briefWithSlots, [
    makeAsset('a1', 'Trailer.mp4', 'trailer', 20),
  ]);
  assert.equal(partial.canAutoEdit, false);
  assert.equal(partial.missingRequired.length, 2);
  assert.ok(partial.warningMessage?.includes('Reaksi dan testimoni'));
  assert.ok(partial.warningMessage?.includes('Bumper WAJIB ENDING'));

  // All required uploaded -> unlocked!
  const complete = analyzeMaterialReadiness(briefWithSlots, [
    makeAsset('a1', 'Trailer.mp4', 'trailer', 20),
    makeAsset('a2', 'Reaksi.mp4', 'reaksi', 15),
    makeAsset('a3', 'Bumper_Ending.mp4', 'bumper', 4),
  ]);
  assert.equal(complete.canAutoEdit, true);
  assert.equal(complete.missingRequired.length, 0);
  assert.equal(complete.warningMessage, null);
});

test('autoBuildSequenceFromBrief orders clips correctly, caps hook <=40%, and keeps bumper strictly last', () => {
  const built = autoBuildSequenceFromBrief(masaIndahBrief, [
    makeAsset('b', 'Bumper_Ending.mp4', 'bumper', 5),
    makeAsset('t', 'Trailer.mp4', 'trailer', 14),
    makeAsset('h', 'Hook_Podcast.mp4', 'hook', 30), // intentionally too long (>40%)
    makeAsset('r', 'Reaksi_Penonton.mp4', 'reaksi', 18),
    makeAsset('m', 'OST.mp3', 'music', 60, 'audio'),
  ]);
  assert.equal(built.clips[0].category, 'hook');
  assert.equal(built.clips[built.clips.length - 1].category, 'bumper');
  assert.equal(built.bgmAssetId, 'm');
  assert.ok(getHookDurationRatio(built.clips) <= masaIndahBrief.maxHookPercent);
  assert.equal(built.suppressOverlaysOnBumper, true);
});

test('getCanvasDimensions returns true even HD dimensions for 720p and 1080p', () => {
  assert.deepEqual(getCanvasDimensions('9:16', 720), { width: 720, height: 1280 });
  assert.deepEqual(getCanvasDimensions('9:16', 1080), { width: 1080, height: 1920 });
  assert.deepEqual(getCanvasDimensions('4:5', 720), { width: 720, height: 900 });
  assert.deepEqual(getCanvasDimensions('4:5', 1080), { width: 1080, height: 1350 });
  assert.deepEqual(getCanvasDimensions('1:1', 1080), { width: 1080, height: 1080 });
  assert.deepEqual(getCanvasDimensions('16:9', 720), { width: 1280, height: 720 });
  assert.deepEqual(getCanvasDimensions('16:9', 1080), { width: 1920, height: 1080 });
});

test('applyAutoPunchZoom alternates 1.0x and 1.1x while keeping bumper at 1.0x', () => {
  const zoomed = applyAutoPunchZoom(baseClips, 1.1);
  assert.equal(zoomed[0].zoom, 1);
  assert.equal(zoomed[1].zoom, 1.1);
  assert.equal(zoomed[2].zoom, 1);
  assert.equal(zoomed[3].category, 'bumper');
  assert.equal(zoomed[3].zoom, 1);
});

test('shouldWarnHeavyFile flags 4K and >120MB files accurately', () => {
  assert.equal(shouldWarnHeavyFile({ sizeBytes: 15 * 1024 * 1024, width: 1080, height: 1920 }), null);
  assert.ok(shouldWarnHeavyFile({ sizeBytes: 40 * 1024 * 1024, width: 3840, height: 2160 })?.includes('3840'));
  assert.ok(shouldWarnHeavyFile({ sizeBytes: 150 * 1024 * 1024, width: 1080, height: 1920 })?.includes('150 MB'));
});

test('250-iteration randomized stress test on autoBuildSequenceFromBrief & applyAutoPunchZoom', () => {
  // Deterministic LCG PRNG so test is fast, reproducible, and exercises 250 edge cases
  let seed = 20261229;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const modes: CampaignBrief['mode'][] = ['universal', 'film', 'podcast', 'reaksi', 'gaming', 'affiliate'];

  for (let i = 0; i < 250; i++) {
    const mode = modes[Math.floor(rand() * modes.length)];
    const maxHookPercent = i % 5 === 0 ? 0 : 20 + Math.floor(rand() * 35); // 20..54%
    const maxDuration = 20 + Math.floor(rand() * 100); // 20..119s
    const brief: CampaignBrief = {
      ...masaIndahBrief,
      mode,
      maxHookPercent,
      minDuration: 8,
      maxDuration,
      bannedWords: ['falcon', 'remake', 'hoaks'],
    };

    const assets: MediaAsset[] = [];
    const hasHook = rand() > 0.3;
    const hasBumper = rand() > 0.25;
    if (hasHook) {
      assets.push(makeAsset(`h-${i}`, `Hook_${i}.mp4`, 'hook', 3 + rand() * 45));
    }
    const reaksiCount = 1 + Math.floor(rand() * 3);
    for (let r = 0; r < reaksiCount; r++) {
      assets.push(makeAsset(`r-${i}-${r}`, `Reaksi_${r}.mp4`, 'reaksi', 4 + rand() * 25));
    }
    if (rand() > 0.4) {
      assets.push(makeAsset(`t-${i}`, `Trailer_${i}.mp4`, 'trailer', 5 + rand() * 30));
    }
    if (hasBumper) {
      assets.push(makeAsset(`b-${i}`, `Bumper_Ending_${i}.mp4`, 'bumper', 2 + rand() * 4));
    }

    const built = autoBuildSequenceFromBrief(brief, assets, {
      hookText: 'Ini hook film remake dari falcon banget',
      caption: 'Keren banget film remake dari falcon',
      hashtags: [],
    });

    assert.ok(built.clips.length >= 1, `iter ${i}: must produce clips`);
    if (hasBumper) {
      assert.equal(
        built.clips[built.clips.length - 1].category,
        'bumper',
        `iter ${i}: bumper must stay strictly last`
      );
    }

    if (maxHookPercent > 0 && hasHook) {
      const ratio = getHookDurationRatio(built.clips);
      assert.ok(
        ratio <= maxHookPercent + 1.5,
        `iter ${i}: hook ratio ${ratio.toFixed(1)}% exceeded cap ${maxHookPercent}%`
      );
    }

    const totalDur = getSequenceDuration(built.clips);
    assert.ok(
      totalDur <= maxDuration + 1.5,
      `iter ${i}: totalDur ${totalDur.toFixed(1)}s exceeded maxDuration ${maxDuration}s`
    );

    assert.equal(built.hookText.toLowerCase().includes('falcon'), false);
    assert.equal(built.caption.toLowerCase().includes('falcon'), false);
    assert.equal(built.caption.toLowerCase().includes('remake'), false);

    const zoomed = applyAutoPunchZoom(built.clips, 1.1);
    for (const c of zoomed) {
      if (c.category === 'bumper') {
        assert.equal(c.zoom, 1, `iter ${i}: bumper must never zoom`);
      }
      assert.ok(c.endTime > c.startTime, `iter ${i}: clip must have positive duration`);
    }
  }
});

test('autoBuildSequenceFromBrief honors AI vision orderRank, skips off-brief clips, and enables baked-subtitle guard', () => {
  const assets: MediaAsset[] = [
    {
      ...makeAsset('off', 'Random_Cat.mp4', 'other', 8),
      aiScanned: true,
      matchesBrief: false,
      aiOrderRank: 1,
    },
    {
      ...makeAsset('bumper', 'Ending.mp4', 'bumper', 4),
      aiScanned: true,
      matchesBrief: true,
      aiOrderRank: 99,
      hasBakedSubtitles: true, // bumper baked text should NOT suppress body subtitles alone
    },
    {
      ...makeAsset('second', 'Trailer_Scene.mp4', 'trailer', 12),
      aiScanned: true,
      matchesBrief: true,
      aiOrderRank: 20,
      hasBakedSubtitles: true,
    },
    {
      ...makeAsset('first', 'Reaksi_Utama.mp4', 'reaksi', 10),
      aiScanned: true,
      matchesBrief: true,
      aiOrderRank: 10,
      hasBakedSubtitles: false,
    },
  ];
  const built = autoBuildSequenceFromBrief(masaIndahBrief, assets);
  assert.deepEqual(
    built.clips.map((c) => c.assetId),
    ['first', 'second', 'bumper']
  );
  assert.equal(built.clips[0].hasBakedSubtitles, false);
  assert.equal(built.clips[1].hasBakedSubtitles, true);
  assert.equal(built.suppressSubtitlesForBaked, false);
});

test('parseRawBriefText extracts MSB3 Master Creative Brief fields including multi-line DILARANG and Official Bumper', () => {
  const parsed = parseRawBriefText(
    `# MASTER CREATIVE BRIEF
## MY STUPID BOSS 3: ASAL MUASAL
Durasi wajib: 10–120 detik.
Total hook dari luar materi maksimal 40% dari durasi keseluruhan video.
Headline wajib menyebut Bossman atau My Stupid Boss 3 sejak awal video.
Pesan wajib harus sampai kepada penonton:
"My Stupid Boss 3 tayang Lebaran 2027 di bioskop, hiburan wajib saat libur panjang."
Sebelum Official Bumper, tampilkan CTA:
"Nonton My Stupid Boss 3, Lebaran 2027 di Bioskop"
KONSEP 1: Bossman Is Back
Headline: "Bossman dan Kerani balik lagi di My Stupid Boss 3!"
DILARANG:
- Mention akun Falcon Pictures (@falcon)
- Klaim adegan lama sebagai adegan baru
`
  );
  assert.ok(!parsed.title?.toUpperCase().includes('MASTER CREATIVE BRIEF'));
  assert.equal(parsed.requireBumperEnding, true);
  assert.equal(
    parsed.requiredPromoMessage,
    'My Stupid Boss 3 tayang Lebaran 2027 di bioskop, hiburan wajib saat libur panjang.'
  );
  assert.equal(parsed.requiredCta, 'Nonton My Stupid Boss 3, Lebaran 2027 di Bioskop');
  assert.ok(parsed.requiredHookKeywords?.some((k) => k.toLowerCase().includes('bossman')));
  assert.ok(parsed.recommendedHooks?.some((h) => h.includes('Bossman dan Kerani balik lagi')));
  assert.ok(parsed.bannedWords?.includes('falcon'));
});

test('resolvePreBumperCtaWindow anchors Promo+CTA strictly before any trailing Official Bumper', () => {
  const win = resolvePreBumperCtaWindow(baseClips, 37, 5);
  // baseClips total is 37s, last clip (c4 bumper) is 5s -> window ends at 32s
  assert.equal(win.hasTrailingBumper, true);
  assert.equal(win.end, 32);
  assert.equal(win.start, 27);

  const noBumperWin = resolvePreBumperCtaWindow(baseClips.slice(0, 3), 32, 4);
  assert.equal(noBumperWin.hasTrailingBumper, false);
  assert.equal(noBumperWin.end, 32);
  assert.equal(noBumperWin.start, 28);
});

test('runPreExportQualityChecks flags missing subtitles, unsafe Y position, and missing hook keyword', () => {
  const qc = runPreExportQualityChecks(
    {
      ...baseProject,
      subtitles: [],
      subtitlePositionY: 0.84,
      hookText: 'Video lucu banget',
      showHookBanner: true,
      showCtaEndCard: false,
    },
    {
      ...masaIndahBrief,
      requiredHookKeywords: ['Bossman'],
      requiredPromoMessage: 'Tayang Lebaran 2027',
    }
  );
  assert.equal(qc.find((i) => i.id === 'qc-subtitles')?.status, 'warn');
  assert.equal(qc.find((i) => i.id === 'qc-safe-zone')?.status, 'warn');
  assert.equal(qc.find((i) => i.id === 'qc-hook')?.status, 'warn');
  assert.equal(qc.find((i) => i.id === 'qc-cta')?.status, 'warn');
  assert.equal(qc.find((i) => i.id === 'qc-bumper-fit')?.status, 'ok');
});

test('analyzeMaterialReadiness matches numbered/duration clip slots even when uploaded as trailer category', () => {
  const msbBrief: CampaignBrief = {
    ...masaIndahBrief,
    requireReactionFootage: false,
    materialSlots: [
      { category: 'hook', label: 'Klip 1: Bossman memanggil Kerani (25 detik)', required: true },
      { category: 'reaksi', label: 'Klip 2: Makan malam masakan Mami (43 detik)', required: true },
      { category: 'bumper', label: 'Official Bumper', required: true },
    ],
  };
  const readiness = analyzeMaterialReadiness(msbBrief, [
    makeAsset('k1', '1. KLIP MSB.mp4', 'trailer', 25),
    makeAsset('k2', '2. KLIP MSB.mp4', 'trailer', 43),
    makeAsset('ob', 'OFFICIAL BUMPER 2.mp4', 'bumper', 8),
  ]);
  assert.equal(readiness.canAutoEdit, true);
  assert.equal(readiness.missingRequired.length, 0);
  assert.equal(readiness.readyRequiredCount, 3);
});

test('parseRawBriefText extracts requiredHookKeywords without word "wajib" and ensureHookContainsBriefKeyword enforces it', () => {
  const parsed = parseRawBriefText(
    'WAJIB:\n2. Headline menyebut Bossman atau My Stupid Boss 3 pada awal video.'
  );
  assert.deepEqual(parsed.requiredHookKeywords, ['Bossman', 'My Stupid Boss 3']);

  const briefWithKw: CampaignBrief = {
    ...masaIndahBrief,
    requiredHookKeywords: ['Bossman', 'My Stupid Boss 3'],
    recommendedHooks: ['POV: KERJA BARENG BOS YANG TIDAK BISA DITEBAK'],
  };
  assert.equal(
    ensureHookContainsBriefKeyword('POV: KAMU PUNYA ATASAN SEPERTI INI!', [], briefWithKw),
    'POV: KAMU PUNYA ATASAN SEPERTI BOSSMAN!'
  );
  assert.equal(
    ensureHookContainsBriefKeyword(
      'POV: KAMU PUNYA ATASAN SEPERTI INI!',
      ['BEGINILAH RASANYA PUNYA ATASAN SEPERTI BOSSMAN!'],
      briefWithKw
    ),
    'BEGINILAH RASANYA PUNYA ATASAN SEPERTI BOSSMAN!'
  );
});
