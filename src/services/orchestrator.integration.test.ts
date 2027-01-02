import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_BRIEFS } from '../data/seedData';
import type { CampaignBrief, MediaAsset, SequenceProject } from '../types/clip';
import { runAutonomousProduction } from './production/productionOrchestrator';
import type { RenderExecutionResult } from './types';

function makeVideo(id: string, name: string, duration: number, category: MediaAsset['category'] = 'trailer'): MediaAsset {
  return {
    id,
    name,
    kind: 'video',
    category,
    file: new File([new Uint8Array(64)], name, { type: 'video/mp4' }),
    objectUrl: `blob:${id}`,
    duration,
    width: 1080,
    height: 1920,
    sizeBytes: 2_000_000,
    createdAt: Date.now(),
  };
}

function makeProject(brief: CampaignBrief): SequenceProject {
  return {
    id: 'proj-int-1',
    title: 'Integration Test',
    briefId: brief.id,
    aspectRatio: brief.aspectRatio,
    clips: [],
    bgmAssetId: null,
    bgmVolume: 0.22,
    bgmStartOffset: 0,
    subtitles: [],
    captionStyle: 'bold-pop',
    subtitlePositionY: 0.66,
    hookText: '',
    hookStyle: 'cinema-stack',
    showHookBanner: false,
    hookDurationSec: 3.5,
    persistentLabel: '',
    showPersistentLabel: false,
    ctaBannerText: brief.requiredCta,
    showCtaEndCard: false,
    ctaEndDurationSec: 3.5,
    suppressOverlaysOnBumper: true,
    watermarkText: '',
    caption: '',
    hashtags: [],
    selectedNarrative: '',
    createdAt: Date.now(),
  };
}

function makeMockRender(durationSec: number, clippingRatio = 0): RenderExecutionResult {
  return {
    blob: new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])]),
    extension: 'mp4',
    mimeType: 'video/mp4',
    engine: 'webcodecs',
    durationSec,
    sizeBytes: 42_000,
    renderedFrames: Math.round(durationSec * 30),
    width: 1080,
    height: 1920,
    fps: 30,
    renderTimeMs: 120,
    inspection: {
      verified: true,
      containerFormat: 'mp4',
      mimeType: 'video/mp4',
      extensionMatchesContainer: true,
      fileSizeBytes: 42_000,
      measuredDurationSec: durationSec,
      expectedDurationSec: durationSec,
      durationDeltaSec: 0,
      measuredWidth: 1080,
      measuredHeight: 1920,
      expectedWidth: 1080,
      expectedHeight: 1920,
      playableInBrowser: true,
      blackFrameRatio: 0,
      avgSharpness: 28,
      avgLuminance: 132,
      freezeFrameDetected: false,
      sampledFrameCount: 5,
      sampledFramesBase64: [],
      audioVerified: true,
      audioPeak: clippingRatio > 0 ? 0.99 : 0.78,
      audioRmsDb: clippingRatio > 0 ? -6 : -14,
      audioClippingRatio: clippingRatio,
      audioSilenceRatio: 0.04,
      errors: [],
      warnings: [],
    },
  };
}

test('Integration: full 10-engine autonomous pipeline batches 14 assets, runs QC + self-revision, builds publication package', async () => {
  const brief: CampaignBrief = {
    ...INITIAL_BRIEFS[0],
    id: 'brief-int-1',
    title: 'Promo Bossman 2027',
    mode: 'film',
    aspectRatio: '9:16',
    minDuration: 10,
    maxDuration: 28,
    requireBumperEnding: true,
    requiredHashtags: ['#Bossman2027', '#Bioskop'],
    requiredHookKeywords: ['Bossman'],
    requiredCta: 'Saksikan di bioskop mulai 12 Mei!',
    requiredPromoMessage: 'Tayang 12 Mei 2027',
    bannedWords: ['bajakan'],
    rawBrief: 'Wajib durasi 10-28 detik, hashtag #Bossman2027 #Bioskop, dilarang menyebut bajakan, bumper ending wajib utuh.',
  };

  // 14 videos exceeds the old 12-asset cap — orchestrator must scan in multiple batches!
  const assets: MediaAsset[] = [
    ...Array.from({ length: 13 }, (_, i) => makeVideo(`v-${i}`, `Scene_${i + 1}.mp4`, 12, i === 0 ? 'hook' : 'trailer')),
    makeVideo('bumper-1', 'Bumper_Bioskop_Resmi.mp4', 4, 'bumper'),
  ];

  const batchSizes: number[] = [];
  let renderCount = 0;

  const result = await runAutonomousProduction({
    brief,
    assets,
    baseProject: makeProject(brief),
    aiEnabled: true,
    shouldRender: true,
    resolution: 1080,
    fps: 30,
    maxRevisions: 3,
    adapters: {
      parseBriefWithAi: async () => ({
        requiredHashtags: ['#Bossman2027', '#Bioskop'],
        requiredHookKeywords: ['Bossman'],
      }),
      scanAssetsBatch: async (payload) => {
        batchSizes.push(payload.assets.length);
        const first = payload.assets[0];
        const bumper = payload.assets.find((a) => a.name.toLowerCase().includes('bumper'));
        return {
          suggestedHook: 'Kejutan Bossman yang bikin seisi studio kaget!',
          hookOptions: ['Kejutan Bossman yang bikin seisi studio kaget!'],
          suggestedCaption: 'Nonton versi bajakan? Jangan! Tonton resminya!', // triggers banned word self-revision
          cueSheet: [
            {
              id: `cue-${first.id}`,
              assetId: first.id,
              assetName: first.name,
              startTime: 1,
              endTime: 6,
              role: 'hook',
              label: 'Hook',
              reason: 'Ekspresi kuat',
              energy: 5,
              zoom: 1.08,
            },
            ...(bumper
              ? [
                  {
                    id: `cue-${bumper.id}`,
                    assetId: bumper.id,
                    assetName: bumper.name,
                    startTime: 0,
                    endTime: 4,
                    role: 'bumper' as const,
                    label: 'Bumper',
                    reason: 'Ending resmi',
                    energy: 2,
                    zoom: 1,
                  },
                ]
              : []),
          ],
          assets: payload.assets.map((a) => ({
            id: a.id,
            category: a.name.toLowerCase().includes('bumper') ? 'bumper' : 'trailer',
            visualSummary: `Analisa ${a.name}`,
            matchesBrief: true,
            orderRank: a.name.toLowerCase().includes('bumper') ? 99 : 1,
          })),
        };
      },
      renderSequence: async (proj) => {
        renderCount++;
        const total = proj.clips.reduce((acc, c) => acc + Math.max(0.5, (c.endTime - c.startTime) / (c.speed || 1)), 0);
        // Simulate audio clipping on first render so self-revision must fix gain & re-render!
        return makeMockRender(total, renderCount === 1 ? 0.02 : 0);
      },
    },
  });

  // Verify batching >12 assets
  assert.deepEqual(batchSizes, [6, 6, 2]);
  assert.equal(result.assetAnalyses.length, 14);
  assert.ok(result.project.clips.length >= 2);
  assert.equal(result.project.clips[result.project.clips.length - 1].category, 'bumper');
  assert.ok(renderCount >= 2, 'Self-revision must re-render after fixing audio clipping');
  assert.ok(result.revisions.length >= 1);
  assert.equal(result.qcReport.scores.mandatoryPassed, true);
  assert.ok(!result.publicationPackage.fullCaption.toLowerCase().includes('bajakan'));
  assert.ok(result.publicationPackage.fullCaption.includes('#Bossman2027'));
  assert.ok(result.publicationPackage.edlJson.includes('"edlVersion": 1'));
  assert.equal(result.job.status, 'completed');
});

test('Integration: AbortController cleanly cancels autonomous production mid-flight', async () => {
  const brief: CampaignBrief = { ...INITIAL_BRIEFS[0], id: 'brief-abort' };
  const assets = [makeVideo('v-1', 'Clip1.mp4', 15)];
  const ctrl = new AbortController();

  await assert.rejects(
    async () => {
      await runAutonomousProduction({
        brief,
        assets,
        baseProject: makeProject(brief),
        aiEnabled: true,
        shouldRender: false,
        signal: ctrl.signal,
        adapters: {
          parseBriefWithAi: async () => {
            ctrl.abort();
            return {};
          },
        },
      });
    },
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );
});
