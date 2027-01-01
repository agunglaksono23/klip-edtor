import test from 'node:test';
import assert from 'node:assert/strict';
import {
  autoAssignHighlightWords,
  chunkSubtitlesForViral,
  cleanSequentialDuplicateSubtitles,
  dedupePromoAndCta,
  enforceBriefCaption,
  findMissingSubtitleSlotIndices,
  getDefaultFontsForMode,
  OVERLAY_FONTS,
  parseSrtContent,
  pickViralEmojiForText,
  removeFillerWordsFromSubtitles,
  resolveSubtitleRenderY,
  scrubBannedWords,
  shiftSubtitles,
} from './overlayStyles';
import type { CampaignBrief, ClippingMode } from '../types/clip';

const sampleBrief: CampaignBrief = {
  id: 'b-test',
  title: 'Test Film Brief',
  version: 'v2',
  mode: 'film',
  createdDate: '2026',
  platform: 'Campaign',
  allowedPlatforms: ['TikTok', 'Instagram'],
  objective: 'Test',
  rawBrief: 'Test',
  aspectRatio: '9:16',
  minDuration: 10,
  maxDuration: 120,
  maxHookPercent: 40,
  requireReactionFootage: true,
  requireMixingAsset: true,
  requireBumperEnding: true,
  bumperLabel: 'Bumper',
  requiredHashtags: ['#MasaIndahLainnya', '#filmmasaindahlainnya'],
  requiredCta: 'Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop',
  optionalScreenLabel: '',
  bannedWords: ['falcon', '@falcon', '#falcon', 'remake', 'hoaks'],
  narratives: [],
  recommendedHooks: [],
  castList: [],
  materialSlots: [],
  defaultCaptionStyle: 'bold-pop',
};

test('parseSrtContent handles comma/dot timestamps, HTML tags, and multiline cues', () => {
  const srt = `\uFEFF1\r\n00:00:00,000 --> 00:00:03,200\r\n<i>Halo semua</i> penonton\r\nsetia bioskop\r\n\r\n2\n00:00:03.500 --> 00:00:06.800\nChemistry Tora & Vino pecah banget!\n\nINVALID BLOCK\n\n3\n00:00:08,000 --> 00:00:07,000\nReversed ignored\n`;
  const parsed = parseSrtContent(srt);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, 'Halo semua penonton setia bioskop');
  assert.equal(parsed[0].start, 0);
  assert.equal(parsed[0].end, 3.2);
  assert.equal(parsed[1].start, 3.5);
  assert.equal(parsed[1].end, 6.8);
});

test('chunkSubtitlesForViral splits sentences into <=3-word balanced chunks preserving timing', () => {
  const input = [
    { id: 's1', start: 0, end: 6, text: 'Dua orang dari dunia yang berbeda jauh justru jadi sahabat terbaik' },
  ];
  const chunks = chunkSubtitlesForViral(input, 3);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks[chunks.length - 1].end, 6);
  for (let i = 0; i < chunks.length; i++) {
    const wc = chunks[i].text.split(/\s+/).length;
    assert.ok(wc >= 1 && wc <= 3, `Expected 1..3 words, got ${wc}: "${chunks[i].text}"`);
    assert.ok(chunks[i].end > chunks[i].start, 'Each chunk must have positive duration');
    if (i > 0) assert.ok(chunks[i].start >= chunks[i - 1].end - 0.01, 'Chunks must stay ordered');
  }
});

test('scrubBannedWords removes bare words, @mentions, and #hashtags cleanly', () => {
  const res = scrubBannedWords(
    'Film remake keren dari @falcon dan #falcon yang wajib ditonton!',
    ['falcon', '@falcon', '#falcon', 'remake']
  );
  assert.equal(res.clean.toLowerCase().includes('falcon'), false);
  assert.equal(res.clean.toLowerCase().includes('remake'), false);
  assert.ok(res.clean.includes('keren'));
  assert.ok(res.removed.length >= 3);
});

test('enforceBriefCaption guarantees zero banned words, required CTA, and required hashtags', () => {
  const raw = 'Film remake kocak dari @falcon banget!';
  const out = enforceBriefCaption(raw, sampleBrief);
  assert.equal(out.toLowerCase().includes('falcon'), false);
  assert.equal(out.toLowerCase().includes('remake'), false);
  assert.ok(out.includes('Nonton Masa Indah Lainnya 14 Januari 2027 di Bioskop'));
  assert.ok(out.includes('#MasaIndahLainnya'));
  assert.ok(out.includes('#filmmasaindahlainnya'));
});

test('all clipping modes map to valid font/style presets', () => {
  const modes: ClippingMode[] = ['universal', 'film', 'podcast', 'reaksi', 'gaming', 'affiliate', 'custom'];
  for (const mode of modes) {
    const preset = getDefaultFontsForMode(mode);
    assert.ok(OVERLAY_FONTS[preset.hookFont]);
    assert.ok(OVERLAY_FONTS[preset.subtitleFont]);
    assert.ok(preset.subtitlePositionY >= 0.5 && preset.subtitlePositionY <= 0.8);
  }
});

test('150-iteration stress test for SRT parsing + viral chunking + banned-word scrubbing', () => {
  const sampleWords = ['Tora', 'Vino', 'bikin', 'ngakak', 'dan', 'terharu', 'banget', 'di', 'bioskop', '14', 'Januari'];
  for (let i = 0; i < 150; i++) {
    const len = 2 + (i % 12);
    const words = Array.from({ length: len }, (_, k) => sampleWords[(i + k) % sampleWords.length]);
    const dur = 1.5 + (i % 8);
    const start = i * 0.5;
    const end = start + dur;
    const chunked = chunkSubtitlesForViral(
      [{ id: `t-${i}`, start, end, text: words.join(' ') }],
      3
    );
    assert.ok(chunked.length >= 1);
    assert.equal(chunked[0].start, Number(start.toFixed(2)));
    assert.equal(chunked[chunked.length - 1].end, Number(end.toFixed(2)));
    for (const c of chunked) {
      assert.ok(c.text.split(/\s+/).length <= 3);
      assert.ok(c.end > c.start);
    }

    const polluted = `${words.join(' ')} remake @falcon #falcon`;
    const clean = enforceBriefCaption(polluted, sampleBrief);
    assert.equal(clean.toLowerCase().includes('falcon'), false);
    assert.equal(clean.toLowerCase().includes('remake'), false);
    assert.ok(clean.includes('#MasaIndahLainnya'));
  }
});

test('cleanSequentialDuplicateSubtitles collapses echo repetitions and chunkSubtitlesForViral avoids sub-0.55s flashes', () => {
  const cleaned = cleanSequentialDuplicateSubtitles([
    { id: '1', start: 0, end: 1, text: 'Kerani...' },
    { id: '2', start: 1.1, end: 2, text: 'Kerani!' },
    { id: '3', start: 2.2, end: 4, text: 'Kerani Kerani Kerani Kerani!' },
    { id: '4', start: 4.1, end: 4.4, text: '...' },
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].end, 2);
  assert.equal(cleaned[1].text, 'Kerani Kerani');

  const shortSplit = chunkSubtitlesForViral(
    [{ id: 's1', start: 0, end: 0.9, text: 'Halo apa kabar bossman' }],
    2
  );
  assert.equal(shortSplit.length, 1, 'Should keep 0.9s line whole instead of flashing 0.45s fragments');
});

test('findMissingSubtitleSlotIndices detects uncovered body clips after partial single-shot transcripts', () => {
  const slots = [
    { seqStart: 0, seqEnd: 6 },
    { seqStart: 6, seqEnd: 7.2 }, // tiny <1.8s beat ignored
    { seqStart: 7.2, seqEnd: 16 },
    { seqStart: 16, seqEnd: 24 },
  ];
  const subs = [{ start: 0.4, end: 5.5, text: 'Kerani masuk sekarang' }];
  const missing = findMissingSubtitleSlotIndices(slots, subs, 1.8);
  assert.deepEqual(missing, [2, 3]);
});

test('resolveSubtitleRenderY keeps landscape fit-blur subtitles cleanly below video frame in 9:16', () => {
  const yFitBlur = resolveSubtitleRenderY(0.62, {
    fitMode: 'fit-blur',
    isBumper: false,
    stageWidth: 1080,
    stageHeight: 1920,
    sourceWidth: 1920,
    sourceHeight: 1080,
  });
  // Centered 16:9 in 9:16 ends at ~0.658; subtitle should sit cleanly below it (~0.723)
  assert.ok(yFitBlur > 0.7 && yFitBlur <= 0.79, `Expected yFitBlur in (0.7, 0.79], got ${yFitBlur}`);

  // Full-bleed vertical fill clip keeps exact user Y
  const yFill = resolveSubtitleRenderY(0.62, {
    fitMode: 'fill',
    isBumper: false,
    stageWidth: 1080,
    stageHeight: 1920,
    sourceWidth: 1080,
    sourceHeight: 1920,
  });
  assert.equal(yFill, 0.62);
});

test('subtitle polish tools remove fillers, shift timing safely, auto-highlight, and pick viral emojis', () => {
  const cleaned = removeFillerWordsFromSubtitles([
    { id: '1', start: 0, end: 2, text: 'Eh anu ini fakta gila banget' },
    { id: '2', start: 2, end: 3, text: 'eee hmm' },
  ]);
  assert.equal(cleaned.removedCount, 4);
  assert.equal(cleaned.subtitles.length, 1);
  assert.equal(cleaned.subtitles[0].text, 'ini fakta gila banget');

  const shiftedBack = shiftSubtitles(
    [
      { id: 'a', start: 0.1, end: 1.5, text: 'Awal' },
      { id: 'b', start: 2.0, end: 3.5, text: 'Tengah' },
    ],
    -0.2,
    3.6
  );
  assert.equal(shiftedBack[0].start, 0);
  assert.equal(shiftedBack[1].start, 1.8);

  const highlighted = autoAssignHighlightWords([
    { id: 'h1', start: 0, end: 2, text: 'ini cuma 3 detik rahasia' },
  ]);
  assert.ok(highlighted[0].highlightWord, 'Should auto-pick a strong highlight word');

  assert.equal(pickViralEmojiForText('Untung 10 juta rupiah!'), '💰');
  assert.equal(pickViralEmojiForText('Sumpah kaget banget'), '😱');
  assert.equal(pickViralEmojiForText('Meja kayu biasa'), null);
});

test('dedupePromoAndCta collapses heavily overlapping promo and CTA copy into a single clean line', () => {
  const dup = dedupePromoAndCta(
    'My Stupid Boss 3 tayang Lebaran 2027 di bioskop, hiburan wajib saat libur panjang.',
    'Nonton My Stupid Boss 3, Lebaran 2027 di Bioskop!'
  );
  assert.ok(dup.promo && !dup.cta, `Expected fuller promo alone, got ${JSON.stringify(dup)}`);

  const distinct = dedupePromoAndCta(
    'Rilis resmi 14 Mei hanya di bioskop kesayangan.',
    'Komentar karakter favoritmu sekarang!'
  );
  assert.equal(distinct.promo, 'Rilis resmi 14 Mei hanya di bioskop kesayangan.');
  assert.equal(distinct.cta, 'Komentar karakter favoritmu sekarang!');
});


