import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMasterBriefDirectives,
  normalizeBriefPayload,
} from '../../api/_lib/gemini';
import { validateProjectAgainstBrief } from './briefEngine';
import { enforceBriefCaption } from './overlayStyles';
import type { CampaignBrief, SequenceProject } from '../types/clip';

const msb3Brief: CampaignBrief = {
  id: 'msb3',
  title: 'MY STUPID BOSS 3: Asal Muasal',
  version: '1.0',
  mode: 'film',
  createdDate: '2027-01-01',
  platform: 'TikTok, Instagram Reels',
  allowedPlatforms: ['TikTok', 'Instagram Reels'],
  objective: 'Membangun antusiasme My Stupid Boss 3',
  rawBrief: 'Master Creative Brief',
  aspectRatio: '9:16',
  minDuration: 10,
  maxDuration: 120,
  maxHookPercent: 40,
  requireReactionFootage: false,
  requireMixingAsset: false,
  requireBumperEnding: true,
  bumperLabel: 'Official Bumper',
  requiredHashtags: ['#MyStupidBoss3', '#FilmMyStupidBoss3', '#kontenfcmsb3'],
  requiredCta: 'Nonton My Stupid Boss 3, Lebaran 2027 di Bioskop!',
  requiredPromoMessage: 'My Stupid Boss 3 tayang Lebaran 2027 di bioskop, hiburan wajib saat libur panjang.',
  requiredHookKeywords: ['Bossman', 'Boss Man', 'My Stupid Boss 3'],
  editorialConcepts: [
    {
      title: 'BOSS MAN IS BACK',
      theme: 'Nostalgia',
      headline: 'MASIH INGAT BAGAIMANA BOSS MAN MEMANGGIL KERANI?',
      flow: 'Opening → Momen Bossman panggil Kerani → CTA → Bumper',
    },
  ],
  prohibitedRules: ['Dilarang tag/hashtag Falcon'],
  editingStandards: ['Official Bumper utuh tanpa dipotong'],
  endingOrder: 'Pesan promosi → CTA → Official Bumper utuh',
  optionalScreenLabel: '',
  bannedWords: ['falcon'],
  narratives: [],
  recommendedHooks: ['MASIH INGAT BAGAIMANA BOSS MAN MEMANGGIL KERANI?'],
  castList: [
    { name: 'Reza Rahadian', role: 'Bossman' },
    { name: 'BCL', role: 'Kerani' },
  ],
  materialSlots: [],
  defaultCaptionStyle: 'bold-pop',
};

test('normalizeBriefPayload preserves Master Creative Brief structured fields', () => {
  const normalized = normalizeBriefPayload({
    title: msb3Brief.title,
    mode: 'film',
    aspectRatio: '9:16',
    minDuration: 10,
    maxDuration: 120,
    requiredPromoMessage: msb3Brief.requiredPromoMessage,
    requiredHookKeywords: msb3Brief.requiredHookKeywords,
    editorialConcepts: msb3Brief.editorialConcepts,
    prohibitedRules: msb3Brief.prohibitedRules,
    editingStandards: msb3Brief.editingStandards,
    endingOrder: msb3Brief.endingOrder,
  });
  assert.equal(normalized.requiredPromoMessage, msb3Brief.requiredPromoMessage);
  assert.deepEqual(normalized.requiredHookKeywords, msb3Brief.requiredHookKeywords);
  assert.equal((normalized.editorialConcepts as unknown[]).length, 1);
  assert.equal(normalized.endingOrder, msb3Brief.endingOrder);

  const formatted = formatMasterBriefDirectives(normalized);
  assert.ok(formatted.includes('Pesan Promosi Wajib'));
  assert.ok(formatted.includes('Bossman'));
  assert.ok(formatted.includes('BOSS MAN IS BACK'));
  assert.ok(formatted.includes('LARANGAN CAMPAIGN'));
});

test('enforceBriefCaption weaves promo message, CTA, and required hashtags while scrubbing banned words', () => {
  const caption = enforceBriefCaption('Momen kocak Bossman bareng Falcon!', msb3Brief);
  assert.ok(!caption.toLowerCase().includes('falcon'));
  assert.ok(caption.includes('hiburan wajib saat libur panjang'));
  assert.ok(caption.includes('Nonton My Stupid Boss 3'));
  assert.ok(caption.includes('#MyStupidBoss3'));
  assert.ok(caption.includes('#kontenfcmsb3'));
});

test('validateProjectAgainstBrief enforces hook keywords and promo message', () => {
  const badProj = {
    id: 'p1',
    title: 'Clip',
    aspectRatio: '9:16',
    clips: [
      { id: 'c1', assetId: 'a1', title: 'Klip 1', category: 'trailer', startTime: 0, endTime: 18, fitMode: 'fill', focusX: 0.5, focusY: 0.4, zoom: 1, speed: 1, volume: 1 },
      { id: 'b1', assetId: 'ab', title: 'Official Bumper', category: 'bumper', startTime: 0, endTime: 5, fitMode: 'fill', focusX: 0.5, focusY: 0.5, zoom: 1, speed: 1, volume: 1 },
    ],
    bgmAssetId: null,
    bgmVolume: 0.25,
    subtitles: [],
    captionStyle: 'bold-pop',
    hookText: 'Adegan kocak banget hari ini',
    showHookBanner: true,
    persistentLabel: '',
    showPersistentLabel: false,
    ctaBannerText: '',
    showCtaEndCard: false,
    watermarkText: '',
    caption: 'Tonton sekarang ya #MyStupidBoss3 #FilmMyStupidBoss3 #kontenfcmsb3',
    hashtags: ['#MyStupidBoss3', '#FilmMyStupidBoss3', '#kontenfcmsb3'],
    selectedNarrative: '',
    createdAt: Date.now(),
  } as unknown as SequenceProject;

  const badCheck = validateProjectAgainstBrief(badProj, msb3Brief);
  assert.equal(badCheck.checks.find((c) => c.id === 'hook-keyword')?.passed, false);
  assert.equal(badCheck.checks.find((c) => c.id === 'promo-message')?.passed, false);

  const goodProj: SequenceProject = {
    ...badProj,
    hookText: 'Ada-ada saja kelakuan Bossman!',
    caption: enforceBriefCaption('Momen paling absurd di kantor!', msb3Brief),
  };
  const goodCheck = validateProjectAgainstBrief(goodProj, msb3Brief);
  assert.equal(goodCheck.checks.find((c) => c.id === 'hook-keyword')?.passed, true);
  assert.equal(goodCheck.checks.find((c) => c.id === 'promo-message')?.passed, true);
  assert.equal(goodCheck.ready, true);
});
