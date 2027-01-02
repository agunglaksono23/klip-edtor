import type {
  AssetCategory,
  CampaignBrief,
  CueRole,
  CueSheetItem,
  MediaAsset,
} from '../../types/clip';
import { deduplicateVariantAssets, isLikelyBumperAsset } from '../../utils/cueSheetEngine';
import type {
  AssetAnalysisResult,
  DuplicateGroup,
  ProcessingProvenance,
  SceneMoment,
  SemanticAssetIndex,
} from '../types';

function normalizeAssetStem(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/\b(vertical|vert|portrait|landscape|sosmed|social|reels|tiktok|shorts|9x16|16x9|4x5|1x1|hd|fhd|4k|copy|final|v\d+)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Detects exact duplicates and multi-aspect-ratio variants (e.g., 16:9 vs 9:16
 * copies of the exact same teaser) so the story planner never repeats the same clip.
 */
export function detectDuplicateAssets(
  assets: MediaAsset[],
  analyses: AssetAnalysisResult[]
): DuplicateGroup[] {
  const videos = assets.filter((a) => a.kind === 'video');
  const analysisMap = new Map(analyses.map((a) => [a.assetId, a]));
  const groups: DuplicateGroup[] = [];
  const used = new Set<string>();

  // 1. Reuse existing variant deduplication preference (favors vertical/numbered clips)
  const keptIds = new Set(deduplicateVariantAssets(videos).map((v) => v.id));

  for (let i = 0; i < videos.length; i++) {
    const a = videos[i];
    if (used.has(a.id)) continue;
    const stemA = normalizeAssetStem(a.name);
    const dupes: MediaAsset[] = [];

    for (let j = i + 1; j < videos.length; j++) {
      const b = videos[j];
      if (used.has(b.id)) continue;
      const durDiff = Math.abs((a.duration || 0) - (b.duration || 0));
      const sizeSame = a.sizeBytes > 0 && a.sizeBytes === b.sizeBytes;
      const stemB = normalizeAssetStem(b.name);
      const sameStem = stemA.length >= 4 && stemA === stemB;

      if (sizeSame && durDiff <= 0.3) {
        dupes.push(b);
      } else if (sameStem && durDiff <= 1.2) {
        dupes.push(b);
      }
    }

    if (dupes.length > 0) {
      const members = [a, ...dupes];
      const canonical =
        members.find((m) => keptIds.has(m.id)) ??
        members.sort((x, y) => {
          const xVert = (x.height ?? 0) >= (x.width ?? 0) ? 1 : 0;
          const yVert = (y.height ?? 0) >= (y.width ?? 0) ? 1 : 0;
          return yVert - xVert || (analysisMap.get(y.id)?.visual?.visualQuality ?? 0) - (analysisMap.get(x.id)?.visual?.visualQuality ?? 0);
        })[0];
      const dupIds = members.filter((m) => m.id !== canonical.id).map((m) => m.id);
      members.forEach((m) => used.add(m.id));
      const isIdentical = dupIds.some((id) => {
        const d = videos.find((v) => v.id === id);
        return d && d.sizeBytes === canonical.sizeBytes;
      });
      groups.push({
        groupId: `dup-${groups.length + 1}`,
        canonicalAssetId: canonical.id,
        duplicateAssetIds: dupIds,
        reason: isIdentical ? 'identical_fingerprint' : 'same_content_aspect_variant',
        confidence: isIdentical ? 0.98 : 0.84,
      });
    }
  }

  return groups;
}

function collectTranscriptForRange(
  analysis: AssetAnalysisResult | undefined,
  start: number,
  end: number
): string {
  if (!analysis || analysis.transcriptRows.length === 0) return '';
  return analysis.transcriptRows
    .filter((r) => r.end > start + 0.05 && r.start < end - 0.05)
    .map((r) => r.text.trim())
    .filter(Boolean)
    .join(' ');
}

function inferEmotionsAndPotential(
  text: string,
  role: CueRole,
  energy: number
): { emotions: string[]; comedicPotential: number; emotionalIntensity: number; hookPotential: number } {
  const lower = text.toLowerCase();
  const emotions: string[] = [];
  let comedic = 30;
  let emotional = Math.min(95, energy * 16 + 15);
  let hook = Math.min(95, energy * 15 + (role === 'hook' ? 28 : 10));

  if (/\b(lucu|ngakak|kocak|ketawa|haha|gokil|kacau|parah|astaga|waduh|ampus)\b/i.test(lower)) {
    emotions.push('humor');
    comedic += 42;
    hook += 12;
  }
  if (/\b(kaget|shock|serius|beneran|gila|ternyata|rahasia|bongkar|plot twist|!\s*$)\b/i.test(lower)) {
    emotions.push('kejutan');
    emotional += 18;
    hook += 18;
  }
  if (/\b(sedih|nangis|haru|sayang|rindu|kecewa|marah|kesal|baper)\b/i.test(lower)) {
    emotions.push('emosional');
    emotional += 24;
    hook += 10;
  }
  if (/\b(enak|keren|mantap|gampang|hemat|diskon|gratis|promo|terbaik|rekomendasi)\b/i.test(lower)) {
    emotions.push('antusias');
    hook += 8;
  }
  if (emotions.length === 0) emotions.push(role === 'reaction' ? 'reaksi' : role === 'bumper' ? 'netral' : 'informatif');

  return {
    emotions,
    comedicPotential: Math.max(10, Math.min(99, Math.round(comedic))),
    emotionalIntensity: Math.max(10, Math.min(99, Math.round(emotional))),
    hookPotential: Math.max(10, Math.min(99, Math.round(hook))),
  };
}

/**
 * Engine 03 entry point: converts AI Vision cue outputs + Media Intelligence
 * audio/visual profiles into a confidence-tracked SemanticAssetIndex.
 * Never claims heuristic interpretations as verified facts.
 */
export function buildSemanticAssetIndex(
  assets: MediaAsset[],
  analyses: AssetAnalysisResult[],
  aiCueItems: CueSheetItem[],
  brief: CampaignBrief,
  builtWith: ProcessingProvenance
): SemanticAssetIndex {
  const analysisMap = new Map(analyses.map((a) => [a.assetId, a]));
  const videoAssets = assets.filter((a) => a.kind === 'video');
  const duplicates = detectDuplicateAssets(assets, analyses);
  const droppedDuplicateIds = new Set(duplicates.flatMap((g) => g.duplicateAssetIds));
  const castNames = brief.castList.map((c) => c.name).filter(Boolean);

  const assetCategories: Record<string, AssetCategory> = {};
  for (const a of assets) {
    const an = analysisMap.get(a.id);
    assetCategories[a.id] = an?.inferredCategory ?? a.category;
  }

  const moments: SceneMoment[] = [];
  const coveredAssets = new Set<string>();

  // 1. Ingest AI Vision-identified moments first (high semantic richness)
  for (let i = 0; i < aiCueItems.length; i++) {
    const cue = aiCueItems[i];
    const asset = videoAssets.find((v) => v.id === cue.assetId);
    if (!asset) continue;
    const analysis = analysisMap.get(asset.id);
    const start = Math.max(0, Math.min(asset.duration - 0.3, cue.startTime));
    const end = Math.max(start + 0.3, Math.min(asset.duration, cue.endTime));
    const transcript = collectTranscriptForRange(analysis, start, end);
    const signals = inferEmotionsAndPotential(
      `${cue.label} ${cue.reason} ${transcript}`,
      cue.role,
      cue.energy
    );
    const matchedCast = castNames.filter((n) =>
      `${cue.label} ${cue.reason} ${transcript}`.toLowerCase().includes(n.toLowerCase())
    );
    const isBumper = cue.role === 'bumper' || isLikelyBumperAsset(asset);
    const qualityPct = Math.round((analysis?.visual?.visualQuality ?? 0.78) * 100);
    const isDup = droppedDuplicateIds.has(asset.id);

    const isAiBacked = builtWith === 'ai' || builtWith === 'hybrid';
    const hasGroundedEvidence = Boolean(transcript || analysis?.visualSummary);

    coveredAssets.add(asset.id);
    moments.push({
      momentId: `mom-ai-${i}-${asset.id.slice(-5)}`,
      assetId: asset.id,
      assetName: asset.name,
      sourceStart: Number(start.toFixed(1)),
      sourceEnd: Number(end.toFixed(1)),
      sceneDescription: cue.reason || cue.label || analysis?.visualSummary || asset.name,
      transcript,
      speakerNames: matchedCast,
      visibleSubjects: matchedCast,
      actions: cue.label ? [cue.label] : [],
      emotions: signals.emotions,
      visualContext: analysis?.visualSummary || (isBumper ? 'Bumper/Logo resmi akhir' : 'Adegan video upload'),
      audioContext: transcript ? 'Dialog terdeteksi' : analysis?.audio.hasAudio ? 'Audio aktif' : 'Hening / tanpa dialog',
      narrativeRole: isBumper ? 'bumper' : cue.role,
      relevanceScore: isDup ? 45 : analysis?.matchesBrief === false ? 35 : isBumper ? 95 : Math.min(98, 68 + cue.energy * 6),
      hookPotential: isBumper ? 10 : signals.hookPotential,
      emotionalIntensity: isBumper ? 15 : signals.emotionalIntensity,
      comedicPotential: isBumper ? 5 : signals.comedicPotential,
      visualQuality: qualityPct,
      energy: cue.energy,
      confidence: builtWith === 'ai' ? 0.88 : builtWith === 'hybrid' ? 0.82 : 0.62,
      isVerifiedFact: isAiBacked && hasGroundedEvidence,
      topic: cue.label || undefined,
      aiRationale:
        cue.reason ||
        (isAiBacked
          ? 'Dipilih AI Vision dari kombinasi timestamp storyboard & konteks brief.'
          : 'Dipilih berdasarkan puncak energi lokal.'),
      provenance: builtWith,
    });
  }

  // 2. Ensure every analyzed non-duplicate video asset has deterministic peak/start candidate moments
  for (const asset of videoAssets) {
    if (coveredAssets.has(asset.id)) continue;
    const analysis = analysisMap.get(asset.id);
    const isBumper = isLikelyBumperAsset(asset) || analysis?.inferredCategory === 'bumper';
    const qualityPct = Math.round((analysis?.visual?.visualQuality ?? 0.72) * 100);

    if (isBumper) {
      moments.push({
        momentId: `mom-bump-${asset.id.slice(-5)}`,
        assetId: asset.id,
        assetName: asset.name,
        sourceStart: 0,
        sourceEnd: Number(Math.max(0.5, asset.duration).toFixed(1)),
        sceneDescription: analysis?.visualSummary || 'Bumper / ending resmi campaign',
        transcript: '',
        speakerNames: [],
        visibleSubjects: [],
        actions: ['ending_bumper'],
        emotions: ['netral'],
        visualContext: 'Bumper penutup utuh',
        audioContext: 'Audio bumper asli',
        narrativeRole: 'bumper',
        relevanceScore: 95,
        hookPotential: 10,
        emotionalIntensity: 15,
        comedicPotential: 5,
        visualQuality: qualityPct,
        energy: 2,
        confidence: 0.75,
        isVerifiedFact: false,
        provenance: 'deterministic',
      });
      continue;
    }

    const peaks = analysis?.audio.audioPeaks ?? [];
    if (peaks.length > 0) {
      peaks.slice(0, 3).forEach((peak, idx) => {
        const start = Math.max(0, Math.min(asset.duration - 0.8, peak.start));
        const end = Math.max(start + 0.8, Math.min(asset.duration, peak.end));
        const transcript = collectTranscriptForRange(analysis, start, end);
        const role: CueRole =
          analysis?.inferredCategory === 'reaksi'
            ? 'reaction'
            : idx === 0 && peak.score >= 0.8
              ? 'hook'
              : peak.score >= 0.9
                ? 'climax'
                : 'setup';
        const energy = Math.max(2, Math.min(5, Math.round(peak.score * 5)));
        const signals = inferEmotionsAndPotential(transcript, role, energy);
        moments.push({
          momentId: `mom-det-${asset.id.slice(-5)}-${idx}`,
          assetId: asset.id,
          assetName: asset.name,
          sourceStart: Number(start.toFixed(1)),
          sourceEnd: Number(end.toFixed(1)),
          sceneDescription: transcript
            ? `Puncak dialog/energi: "${transcript.slice(0, 72)}"`
            : `Puncak energi audio lokal (skor ${(peak.score * 100).toFixed(0)}%)`,
          transcript,
          speakerNames: castNames.filter((n) => transcript.toLowerCase().includes(n.toLowerCase())),
          visibleSubjects: [],
          actions: [],
          emotions: signals.emotions,
          visualContext: analysis?.visualSummary || 'Ditemukan dari puncak audio lokal',
          audioContext: `RMS peak ${(peak.score * 100).toFixed(0)}%`,
          narrativeRole: role,
          relevanceScore: droppedDuplicateIds.has(asset.id) ? 40 : Math.round(55 + peak.score * 30),
          hookPotential: signals.hookPotential,
          emotionalIntensity: signals.emotionalIntensity,
          comedicPotential: signals.comedicPotential,
          visualQuality: qualityPct,
          energy,
          confidence: transcript ? 0.68 : 0.48,
          isVerifiedFact: false,
          topic: role === 'climax' ? 'Puncak Energi' : role === 'hook' ? 'Kandidat Pembuka' : 'Konteks',
          aiRationale: transcript
            ? 'Dipilih secara lokal berdasarkan puncak energi audio dan ketersediaan dialog.'
            : 'Dipilih secara lokal berdasarkan puncak energi audio (analisa semantik AI tidak aktif).',
          provenance: 'deterministic',
        });
      });
    } else {
      const end = Number(Math.min(asset.duration, 7.5).toFixed(1));
      const transcript = collectTranscriptForRange(analysis, 0, end);
      moments.push({
        momentId: `mom-det-${asset.id.slice(-5)}-0`,
        assetId: asset.id,
        assetName: asset.name,
        sourceStart: 0,
        sourceEnd: Math.max(0.8, end),
        sceneDescription: analysis?.visualSummary || `Segmen pembuka dari ${asset.name}`,
        transcript,
        speakerNames: [],
        visibleSubjects: [],
        actions: [],
        emotions: ['informatif'],
        visualContext: 'Belum dianalisa visual penuh — segmen deterministik',
        audioContext: transcript ? 'Dialog terdeteksi' : 'Audio belum terverifikasi',
        narrativeRole: analysis?.inferredCategory === 'reaksi' ? 'reaction' : analysis?.inferredCategory === 'hook' ? 'hook' : 'setup',
        relevanceScore: droppedDuplicateIds.has(asset.id) ? 35 : 58,
        hookPotential: 52,
        emotionalIntensity: 48,
        comedicPotential: 30,
        visualQuality: qualityPct,
        energy: 3,
        confidence: 0.38,
        isVerifiedFact: false,
        provenance: 'deterministic',
      });
    }
  }

  const analyzedIds = new Set(analyses.filter((a) => a.status === 'analyzed' || a.status === 'partial').map((a) => a.assetId));
  const unanalyzedAssetIds = assets.filter((a) => !analyzedIds.has(a.id)).map((a) => a.id);

  return {
    moments,
    duplicates,
    assetCategories,
    totalAssets: assets.length,
    analyzedAssets: analyzedIds.size,
    unanalyzedAssetIds,
    builtWith,
  };
}
