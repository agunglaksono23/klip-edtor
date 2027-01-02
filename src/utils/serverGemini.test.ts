import test from 'node:test';
import assert from 'node:assert/strict';
import {
  correctCastNamesInText,
  ensureSubtitlePhraseQuality,
  normalizeBriefPayload,
  normalizeHashtags,
  normalizeSubtitleRows,
  sanitizeJsonText,
  sanitizeScanResponse,
  stripStageDirections,
} from '../../api/_lib/gemini';

test('normalizeHashtags adds leading #, dedupes, and drops banned words', () => {
  const tags = normalizeHashtags(
    ['viral', '#Viral', '#kompetitorX', 'podcast indo', '  #Aman  '],
    ['kompetitorx']
  );
  assert.deepEqual(tags, ['#viral', '#podcastindo', '#Aman']);
});

test('normalizeBriefPayload clamps durations, mode, hashtags, and castList', () => {
  const brief = normalizeBriefPayload({
    title: '  Film Horor  ',
    mode: 'invalid-mode',
    aspectRatio: '99:99',
    minDuration: 0,
    maxDuration: 2,
    maxHookPercent: 200,
    requiredHashtags: ['filmhoror', '#wajib'],
    bannedWords: ['spoiler'],
    recommendedHooks: ['Jangan spoiler akhir cerita'],
    castList: ['Reza Rahadian', { name: 'Aulia', role: 'Pemeran Utama' }],
  });
  assert.equal(brief.title, 'Film Horor');
  assert.equal(brief.mode, 'universal');
  assert.equal(brief.aspectRatio, '9:16');
  assert.equal(brief.minDuration, 5);
  assert.equal(brief.maxDuration, 5);
  assert.equal(brief.maxHookPercent, 100);
  assert.deepEqual(brief.requiredHashtags, ['#filmhoror', '#wajib']);
  assert.deepEqual(brief.castList, [
    { name: 'Reza Rahadian', role: 'Tokoh' },
    { name: 'Aulia', role: 'Pemeran Utama' },
  ]);
  assert.equal(brief.recommendedHooks instanceof Array && brief.recommendedHooks[0], 'Jangan akhir cerita');
});

test('normalizeSubtitleRows clamps timestamps to duration and scrubs banned words', () => {
  const subs = normalizeSubtitleRows(
    [
      { start: -1, end: 2.2, text: 'Halo semua spoiler' },
      { start: 2.5, end: 99, text: 'Tunggu endingnya', highlightWord: 'endingnya' },
      { start: 30, end: 35, text: 'Lewat durasi' },
      { start: 5, end: 5.05, text: 'Terlalu singkat' },
    ],
    12,
    ['spoiler']
  );
  assert.equal(subs.length, 2);
  assert.deepEqual(subs[0], { start: 0, end: 2.2, text: 'Halo semua' });
  assert.deepEqual(subs[1], {
    start: 2.5,
    end: 12,
    text: 'Tunggu endingnya',
    highlightWord: 'endingnya',
  });
});

test('sanitizeScanResponse drops unknown assets, clamps cueSheet, and scrubs hooks', () => {
  const cleaned = sanitizeScanResponse(
    {
      overallSummary: 'Ringkas spoiler',
      suggestedHook: 'Bukan spoiler biasa',
      hookOptions: ['Kaget banget spoiler', 'Cuma 3 detik'],
      suggestedCaption: 'Tonton sekarang tanpa spoiler',
      cueSheet: [
        { assetId: 'v1', startTime: -2, endTime: 40, role: 'hook', label: 'Hook spoiler', reason: 'Panas', energy: 9, zoom: 1.5 },
        { assetId: 'missing', startTime: 0, endTime: 5, role: 'setup', label: 'X', reason: 'Y', energy: 2 },
      ],
      assets: [
        { id: 'v1', category: 'reaksi', hasBakedSubtitles: true, visualSummary: 'Kaget', orderRank: 1, matchesBrief: true },
        { id: 'ghost', category: 'other', hasBakedSubtitles: false, visualSummary: '', orderRank: 9, matchesBrief: false },
      ],
      editDirection: { viralStylePreset: 'cinema-film', directorNote: 'Tanpa spoiler' },
    },
    [{ id: 'v1', duration: 15 }],
    ['spoiler']
  );
  assert.equal(cleaned.suggestedHook, 'Bukan biasa');
  assert.equal((cleaned.cueSheet as unknown[]).length, 1);
  const firstCue = (cleaned.cueSheet as Array<Record<string, unknown>>)[0];
  assert.equal(firstCue.startTime, 0);
  assert.equal(firstCue.endTime, 15);
  assert.equal(firstCue.energy, 5);
  assert.equal(firstCue.zoom, 1.22);
  assert.equal((cleaned.assets as unknown[]).length, 1);
});

test('sanitizeJsonText strips fences and surrounding prose', () => {
  assert.equal(sanitizeJsonText('```json\n{"ok":true}\n```'), '{"ok":true}');
  assert.equal(sanitizeJsonText('Berikut hasilnya: {"a":1} selesai'), '{"a":1}');
});

test('normalizeSubtitleRows clamps overlapping intervals and drops echo noise rows', () => {
  const subs = normalizeSubtitleRows(
    [
      { start: 0, end: 3.0, text: '...Halo dunia!' },
      { start: 2.5, end: 4.5, text: 'Halo dunia' }, // duplicate echo dropped
      { start: 2.8, end: 5.0, text: 'Lanjut cerita seru' }, // overlaps prev end (3.0)
      { start: 5.2, end: 6.0, text: '---' }, // non-alphanumeric noise dropped
    ],
    10,
    []
  );
  assert.equal(subs.length, 2);
  assert.equal(subs[0].text, 'Halo dunia!');
  assert.ok(subs[0].end <= subs[1].start - 0.02, `Expected clamped overlap, got ${subs[0].end} vs ${subs[1].start}`);
});

test('sanitizeScanResponse preserves viralityScore, scoreBreakdown, and scrubbed scoredHooks', () => {
  const cleaned = sanitizeScanResponse(
    {
      overallSummary: 'Bagus',
      suggestedHook: '3 detik bikin kaget',
      hookOptions: ['Opsi 1', 'Opsi 2'],
      viralityScore: 120,
      scoreBreakdown: { hook: 91, pacing: -5, emotion: 84, clarity: 78 },
      scoredHooks: [
        { text: 'Jangan spoiler rahasia ini', angle: 'Controversy', score: 92 },
        { text: 'Cek ini sekarang', angle: 'Curiosity', score: 74 },
      ],
      cueSheet: [],
      assets: [{ id: 'v1', category: 'hook', hasBakedSubtitles: false, visualSummary: 'Keren', orderRank: 1, matchesBrief: true }],
    },
    [{ id: 'v1', duration: 12 }],
    ['spoiler']
  );
  assert.equal(cleaned.viralityScore, 99);
  assert.deepEqual(cleaned.scoreBreakdown, { hook: 91, pacing: 10, emotion: 84, clarity: 78 });
  const sh = cleaned.scoredHooks as Array<{ text: string; angle: string; score: number }>;
  assert.equal(sh.length, 2);
  assert.equal(sh[0].text, 'Jangan rahasia ini');
  assert.equal(sh[0].angle, 'Controversy');
  assert.equal(sh[0].score, 92);
});

test('correctCastNamesInText fixes close phonetic STT slips strictly against castList without altering common words', () => {
  assert.equal(correctCastNamesInText('Krani! Kerany! Kerrani!', ['Kerani']), 'Kerani! Kerani! Kerani!');
  assert.equal(correctCastNamesInText('berani dengan karena makanan enak', ['Kerani']), 'berani dengan karena makanan enak');
  assert.equal(correctCastNamesInText('Raka bilang sama Dina', ['Raka', 'Dina']), 'Raka bilang sama Dina');
});

test('ensureSubtitlePhraseQuality rebuilds balanced phrases when alignment drops words or shreds into single words', () => {
  const verbatim = 'Pak Boss sepakat dengan Bossman ya makanan bininya ini rasanya amburadul sekali';
  const shredded = [
    { start: 0, end: 0.6, text: 'sepakat' },
    { start: 1, end: 1.4, text: 'ya' },
    { start: 2, end: 2.5, text: 'ini' },
    { start: 3, end: 3.6, text: 'amburadul' },
  ];
  const fixed = ensureSubtitlePhraseQuality(shredded, verbatim, 8, []);
  assert.equal(fixed.usedFallback, true);
  assert.ok(fixed.rows.length >= 3);
  const rebuiltWords = fixed.rows.map((r) => r.text).join(' ').split(/\s+/);
  assert.equal(rebuiltWords.length, verbatim.split(/\s+/).length);
  assert.ok(fixed.rows.every((r) => r.text.split(/\s+/).length >= 2));

  const healthy = [
    { start: 0, end: 2, text: 'Pak Boss sepakat' },
    { start: 2, end: 4, text: 'dengan Bossman ya' },
    { start: 4, end: 6, text: 'makanan bininya ini' },
    { start: 6, end: 8, text: 'rasanya amburadul sekali' },
  ];
  const kept = ensureSubtitlePhraseQuality(healthy, verbatim, 8, []);
  assert.equal(kept.usedFallback, false);
  assert.deepEqual(kept.rows, healthy);
});

test('stripStageDirections and normalizeSubtitleRows remove non-speech tags like [tawa] and [musik]', () => {
  assert.equal(stripStageDirections('Halo [tawa] semua (musik) ok'), 'Halo semua ok');
  const subs = normalizeSubtitleRows(
    [
      { start: 0, end: 1.5, text: 'Kerani! [tawa]' },
      { start: 1.8, end: 3.0, text: '[tawa]' },
      { start: 3.2, end: 4.5, text: '(tertawa)' },
      { start: 4.8, end: 6.0, text: '[musik]' },
    ],
    10,
    []
  );
  assert.deepEqual(subs, [{ start: 0, end: 1.5, text: 'Kerani!' }]);
});

test('ensureSubtitlePhraseQuality never overwrites valid PRO subtitles with a short garbled Tier 1 snippet', () => {
  const proRows = [
    { start: 0.5, end: 1.8, text: 'Kerani!' },
    { start: 2.2, end: 3.4, text: 'Kera!' },
  ];
  const checked = ensureSubtitlePhraseQuality(proRows, 'Kare.', 6, []);
  assert.equal(checked.usedFallback, false);
  assert.deepEqual(checked.rows, proRows);
});

test('sanitizeScanResponse preserves scrubbed storyArc and briefCompliance entries', () => {
  const cleaned = sanitizeScanResponse(
    {
      overallSummary: 'Oke',
      suggestedHook: 'Momen paling lucu tanpa spoiler',
      hookOptions: ['Momen paling lucu'],
      storyArc: 'Setup kantor -> makan malam -> punchline tanpa spoiler',
      briefCompliance: [
        { rule: 'Durasi <= 60s', status: 'met', note: 'Total 24 detik' },
        { rule: 'Hindari spoiler', status: 'warning', note: 'Cek ulang kalimat spoiler akhir' },
        { rule: 'Invalid', status: 'bogus', note: 'Dipetakan ke met' },
        { rule: '', status: 'met', note: 'Dibuang' },
      ],
      cueSheet: [],
      assets: [],
    },
    [{ id: 'v1', duration: 20 }],
    ['spoiler']
  );
  assert.equal(cleaned.storyArc, 'Setup kantor -> makan malam -> punchline tanpa');
  const comp = cleaned.briefCompliance as Array<{ rule: string; status: string; note: string }>;
  assert.equal(comp.length, 3);
  assert.equal(comp[0].status, 'met');
  assert.equal(comp[1].status, 'warning');
  assert.equal(comp[1].note, 'Cek ulang kalimat akhir');
  assert.equal(comp[2].status, 'met');
});

test('Audit: all AI_TASK_ROUTES fit inside Vercel 120s Fluid Compute budget (primary + fallback <= 105s) and have fallbacks', async () => {
  const { AI_TASK_ROUTES } = await import('../../api/_lib/aiProviderManager');
  for (const [task, route] of Object.entries(AI_TASK_ROUTES)) {
    assert.ok(route.fallbackModel, `Task ${task} should define a fallbackModel`);
    const totalBudget = route.timeoutMs + (route.fallbackTimeoutMs ?? 0);
    assert.ok(
      totalBudget <= 105_000,
      `Task ${task} combined timeout ${totalBudget}ms exceeds safe 105s Vercel budget`
    );
  }
});

test('Audit: mapGeminiError and classifyAIError map 404, 400, INVALID_JSON, and SDK status cleanly', async () => {
  const { mapGeminiError } = await import('../../api/_lib/gemini');
  const { classifyAIError } = await import('../../api/_lib/aiProviderManager');

  assert.equal(mapGeminiError({ status: 404, message: 'NOT_FOUND model' }).status, 404);
  assert.equal(mapGeminiError({ status: 400, message: 'INVALID_ARGUMENT' }).status, 400);
  assert.equal(mapGeminiError(new Error('INVALID_JSON: unexpected')).status, 502);
  assert.equal(mapGeminiError(new Error('AI_RESPONSE_EMPTY')).status, 502);
  assert.equal(mapGeminiError(new Error('GEMINI_API_KEY_MISSING')).status, 503);
  assert.equal(classifyAIError({ status: 429, message: 'busy' }), 'rate_limit');
  assert.equal(classifyAIError({ status: 403, message: 'denied' }), 'auth');
  assert.equal(classifyAIError(new Error('INVALID_JSON: bad')), 'invalid_json');
});

test('Audit: handlers reject oversized payloads cleanly with JSON 413 under Vercel 4.5MB limit', async () => {
  const { handleScanAssets, handleAnalyzeBrief, handleCritiqueRender } = await import(
    '../../api/_lib/handlers'
  );

  const bigScan = await handleScanAssets({
    brief: { title: 'Test' },
    assets: [{ id: 'a1', name: 'v.mp4', duration: 10, storyboard: 'A'.repeat(4_000_000) }],
  });
  assert.equal(bigScan.status, 413);

  const bigAudio = await handleAnalyzeBrief({
    brief: { title: 'Test' },
    audioBase64: 'A'.repeat(3_900_000),
    subtitleOnly: true,
  });
  assert.equal(bigAudio.status, 413);

  const bigCritique = await handleCritiqueRender({
    framesBase64: ['A'.repeat(4_000_000)],
  });
  assert.equal(bigCritique.status, 413);
});

