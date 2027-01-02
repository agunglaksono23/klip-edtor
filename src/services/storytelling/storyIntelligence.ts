import type { MediaAsset } from '../../types/clip';
import { ensureHookContainsBriefKeyword } from '../../utils/briefEngine';
import { scoreHookText } from '../../utils/localSmartAnalyzer';
import { snapEndToSafeBoundary } from '../editing/boundarySnap';
import type {
  AssetAnalysisResult,
  NarrativeTemplateId,
  ProductionBriefSpec,
  SceneMoment,
  SemanticAssetIndex,
  StoryCandidate,
  StoryCandidateScore,
  StoryPlan,
} from '../types';

function sumDur(moments: SceneMoment[]): number {
  return Number(
    moments.reduce((acc, m) => acc + Math.max(0.2, m.sourceEnd - m.sourceStart), 0).toFixed(1)
  );
}

function dedupeOverlappingMoments(moments: SceneMoment[]): SceneMoment[] {
  const out: SceneMoment[] = [];
  for (const m of moments) {
    if (m.narrativeRole === 'bumper') {
      if (!out.some((x) => x.narrativeRole === 'bumper' && x.assetId === m.assetId)) {
        out.push(m);
      }
      continue;
    }
    const overlap = out.some((x) => {
      if (x.narrativeRole === 'bumper' || x.assetId !== m.assetId) return false;
      const ov = Math.min(x.sourceEnd, m.sourceEnd) - Math.max(x.sourceStart, m.sourceStart);
      const minLen = Math.min(x.sourceEnd - x.sourceStart, m.sourceEnd - m.sourceStart);
      return ov > 1.0 || (minLen > 0 && ov / minLen > 0.55);
    });
    if (!overlap) out.push(m);
  }
  return out;
}

function trimCandidateMomentsToBudget(
  moments: SceneMoment[],
  maxDurationSec: number,
  analysisMap?: Map<string, AssetAnalysisResult>
): SceneMoment[] {
  const bumpers = moments.filter((m) => m.narrativeRole === 'bumper');
  const body = moments.filter((m) => m.narrativeRole !== 'bumper');
  const bumperDur = sumDur(bumpers);
  const avail = Math.max(3, maxDurationSec - bumperDur - 0.25);

  let cur = [...body];
  while (cur.length > 1 && sumDur(cur) > avail) {
    // Drop lowest-relevance setup item first; never drop slot 0 hook if possible
    let dropIdx = -1;
    let lowest = Infinity;
    for (let i = 1; i < cur.length; i++) {
      const m = cur[i];
      const priorityBias = m.narrativeRole === 'climax' ? 25 : m.narrativeRole === 'reaction' ? 12 : 0;
      const score = m.relevanceScore + priorityBias;
      if (score < lowest) {
        lowest = score;
        dropIdx = i;
      }
    }
    if (dropIdx === -1) break;
    cur.splice(dropIdx, 1);
  }

  // Trim setup/lower-priority clips first and snap cuts to sentence/silence boundaries
  let excess = Number((sumDur(cur) - avail).toFixed(2));
  if (excess > 0.08 && cur.length > 0) {
    const roleRank = (r: SceneMoment['narrativeRole']) =>
      r === 'setup' ? 0 : r === 'cta' ? 1 : r === 'reaction' ? 2 : r === 'climax' ? 3 : 4;
    const order = cur
      .map((m, idx) => ({ m, idx }))
      .sort((a, b) => {
        const rd = roleRank(a.m.narrativeRole) - roleRank(b.m.narrativeRole);
        if (rd !== 0) return rd;
        return (b.m.sourceEnd - b.m.sourceStart) - (a.m.sourceEnd - a.m.sourceStart);
      });

    const mutable = cur.map((m) => ({ ...m }));
    for (const { idx } of order) {
      if (excess <= 0.08) break;
      const m = mutable[idx];
      const floorDur = m.narrativeRole === 'hook' || m.narrativeRole === 'climax' ? 2.8 : 2.0;
      const curDur = Math.max(0.2, m.sourceEnd - m.sourceStart);
      const room = Math.max(0, curDur - floorDur);
      if (room <= 0.05) continue;

      const rawTargetEnd = m.sourceEnd - Math.min(room, excess);
      const analysis = analysisMap?.get(m.assetId);
      const hasBoundaries =
        (analysis?.transcriptRows?.length ?? 0) > 0 ||
        (analysis?.audio?.silenceIntervals?.length ?? 0) > 0;
      const snappedEnd = hasBoundaries
        ? snapEndToSafeBoundary({
            sourceStart: m.sourceStart,
            targetEnd: rawTargetEnd,
            minEnd: m.sourceStart + floorDur,
            maxEnd: m.sourceEnd,
            transcriptRows: analysis?.transcriptRows,
            silenceIntervals: analysis?.audio?.silenceIntervals,
            searchBackSec: 2.0,
            searchForwardSec: 0.75,
          })
        : Math.max(m.sourceStart + floorDur, rawTargetEnd);
      const reduced = Math.max(0, m.sourceEnd - snappedEnd);
      if (reduced > 0.05) {
        m.sourceEnd = Number(snappedEnd.toFixed(2));
        excess = Number((excess - reduced).toFixed(2));
      }
    }
    cur = mutable;
  }

  return [...cur, ...bumpers];
}

function scoreStoryCandidate(
  moments: SceneMoment[],
  hookText: string,
  spec: ProductionBriefSpec,
  duplicateIds: Set<string>,
  warnings: string[]
): StoryCandidateScore {
  const body = moments.filter((m) => m.narrativeRole !== 'bumper');
  const bumpers = moments.filter((m) => m.narrativeRole === 'bumper');
  const totalDur = sumDur(moments);
  const { constraints } = spec;

  // Brief compliance
  let briefComp = 100;
  if (constraints.requireBumperEnding && bumpers.length === 0) {
    briefComp -= 30;
    warnings.push('Bumper ending wajib belum ada di alur ini.');
  }
  if (constraints.requireReactionFootage && !body.some((m) => m.narrativeRole === 'reaction')) {
    briefComp -= 20;
  }
  if (totalDur > constraints.maxDurationSec + 0.5) {
    briefComp -= 25;
  } else if (totalDur < constraints.minDurationSec - 0.5) {
    briefComp -= 12;
  }
  if (constraints.requiredHookKeywords.length > 0 && hookText) {
    const lowerHook = hookText.toLowerCase();
    const hasKw = constraints.requiredHookKeywords.some((kw) => lowerHook.includes(kw.toLowerCase()));
    if (!hasKw) briefComp -= 18;
  }

  // Hook strength
  const firstMoment = body[0];
  const hookTextScore = hookText ? scoreHookText(hookText).score : 48;
  const hookStrength = Math.round(
    Math.max(10, Math.min(99, (firstMoment?.hookPotential ?? 50) * 0.55 + hookTextScore * 0.45))
  );

  // Story coherence (has opening + progression + payoff/reaction)
  const roles = new Set(body.map((m) => m.narrativeRole));
  let coherence = 55;
  if (roles.has('hook')) coherence += 15;
  if (roles.has('setup')) coherence += 12;
  if (roles.has('climax') || roles.has('reaction')) coherence += 14;
  if (body.length === 1) coherence -= 10;

  // Dialogue completeness (requires meaningful sentence length; penalizes untranscribed moments honestly)
  const withTranscript = body.filter((m) => m.transcript.trim().split(/\s+/).filter(Boolean).length >= 3).length;
  const dialogueCompleteness =
    body.length === 0
      ? 20
      : withTranscript === 0
        ? 30
        : Math.round(Math.min(96, 32 + (withTranscript / body.length) * 64));

  // Context preservation (bonus when setup precedes climax/reaction)
  const setupIdx = body.findIndex((m) => m.narrativeRole === 'setup');
  const climaxIdx = body.findIndex((m) => m.narrativeRole === 'climax' || m.narrativeRole === 'reaction');
  const contextPreservation =
    setupIdx !== -1 && climaxIdx !== -1 && setupIdx < climaxIdx
      ? 92
      : setupIdx !== -1
        ? 82
        : 68;

  // Visual continuity (fewer erratic asset zigzags = higher score)
  let switches = 0;
  for (let i = 1; i < body.length; i++) {
    if (body[i].assetId !== body[i - 1].assetId) switches++;
  }
  const visualContinuity = Math.max(45, Math.min(96, 94 - Math.max(0, switches - 2) * 10));

  // Emotional & comedic payoff
  const emotionalProgression =
    body.length === 0 ? 40 : Math.round(body.reduce((s, m) => s + m.emotionalIntensity, 0) / body.length);
  const comedicPayoff =
    body.length === 0 ? 35 : Math.round(Math.max(...body.map((m) => m.comedicPotential)));

  // Duration compliance
  let durationCompliance = 95;
  if (totalDur > constraints.maxDurationSec + 0.4) {
    durationCompliance = Math.max(20, 95 - Math.round((totalDur - constraints.maxDurationSec) * 6));
  } else if (totalDur < constraints.minDurationSec - 0.5) {
    durationCompliance = Math.max(35, 95 - Math.round((constraints.minDurationSec - totalDur) * 4));
  } else if (Math.abs(totalDur - constraints.idealDurationSec) <= 8) {
    durationCompliance = 98;
  }

  // Asset quality
  const assetQuality =
    moments.length === 0
      ? 50
      : Math.round(moments.reduce((s, m) => s + m.visualQuality, 0) / moments.length);

  // Repetition avoidance
  const dupHits = body.filter((m) => duplicateIds.has(m.assetId)).length;
  const repetitionAvoidance = Math.max(30, 98 - dupHits * 25);

  const weightedTotal = Math.round(
    briefComp * 0.24 +
      coherence * 0.14 +
      contextPreservation * 0.08 +
      dialogueCompleteness * 0.1 +
      visualContinuity * 0.07 +
      hookStrength * 0.12 +
      emotionalProgression * 0.06 +
      comedicPayoff * 0.04 +
      durationCompliance * 0.08 +
      assetQuality * 0.04 +
      repetitionAvoidance * 0.03
  );

  return {
    briefCompliance: Math.max(0, Math.min(100, briefComp)),
    storyCoherence: Math.max(0, Math.min(100, coherence)),
    contextPreservation,
    dialogueCompleteness,
    visualContinuity,
    hookStrength,
    emotionalProgression,
    comedicPayoff,
    durationCompliance,
    assetQuality,
    repetitionAvoidance,
    weightedTotal: Math.max(0, Math.min(100, weightedTotal)),
  };
}

function chooseTemplateForGenre(spec: ProductionBriefSpec): NarrativeTemplateId {
  switch (spec.detectedGenre) {
    case 'interview':
      return 'interview_qa';
    case 'webinar':
    case 'education':
      return 'educational_breakdown';
    case 'news':
      return 'problem_explanation_solution';
    case 'event':
      return 'event_recap';
    case 'storytelling':
      return 'emotional_storytelling';
    case 'film':
      return 'narrative_recap';
    case 'promo':
      return 'problem_demo_cta';
    case 'gaming':
      return 'highlight_compilation';
    case 'reaction':
      return 'reaction_callback';
    case 'podcast':
      return 'question_answer';
    case 'vlog':
      return 'highlight_compilation';
    default:
      break;
  }
  switch (spec.mode) {
    case 'affiliate':
      return 'problem_demo_cta';
    case 'podcast':
      return 'question_answer';
    case 'reaksi':
      return 'reaction_callback';
    case 'film':
      return 'teaser_reveal_promo';
    case 'gaming':
      return 'highlight_compilation';
    default:
      return 'cold_open_arc';
  }
}

export interface StoryPlannerInput {
  spec: ProductionBriefSpec;
  semanticIndex: SemanticAssetIndex;
  assets: MediaAsset[];
  assetAnalyses?: AssetAnalysisResult[];
  aiPreferredHook?: string;
  aiHookOptions?: string[];
  aiStoryArc?: string;
  aiOrderedMomentIds?: string[];
  preferredCandidateId?: string;
}

/**
 * Engine 04 entry point: constructs multiple distinct storyline candidates from
 * actual uploaded moments (zero fabricated footage or dialogue), scores each
 * candidate across all 11 criteria, and selects the strongest compliant arc.
 */
export function planBestStory(input: StoryPlannerInput): StoryPlan {
  const { spec, semanticIndex, aiPreferredHook, aiHookOptions = [], aiStoryArc } = input;
  const analysisMap = new Map((input.assetAnalyses ?? []).map((a) => [a.assetId, a]));
  const duplicateIds = new Set(semanticIndex.duplicates.flatMap((g) => g.duplicateAssetIds));
  const canonicalMoments = semanticIndex.moments.filter((m) => !duplicateIds.has(m.assetId));
  const pool = canonicalMoments.length > 0 ? canonicalMoments : semanticIndex.moments;

  const bumpers = pool.filter((m) => m.narrativeRole === 'bumper');
  // Only force-append bumpers when the brief requires it (never impose campaign rules universally)
  const requiredBumperPool = spec.constraints.requireBumperEnding ? bumpers.slice(0, 1) : [];
  const bodyPool = pool.filter((m) => m.narrativeRole !== 'bumper');

  const safeHook = ensureHookContainsBriefKeyword(
    aiPreferredHook || aiHookOptions[0] || spec.normalizedBrief.recommendedHooks[0] || '',
    [...aiHookOptions, ...spec.normalizedBrief.recommendedHooks],
    spec.normalizedBrief
  );

  const genreTemplate = chooseTemplateForGenre(spec);
  const candidates: StoryCandidate[] = [];

  // Candidate 1: AI Vision Director's ordered arc (preserved when available)
  if (input.aiOrderedMomentIds && input.aiOrderedMomentIds.length > 0) {
    const byId = new Map(semanticIndex.moments.map((m) => [m.momentId, m]));
    const picked = input.aiOrderedMomentIds
      .map((id) => byId.get(id))
      .filter((m): m is SceneMoment => Boolean(m));
    if (picked.length > 0) {
      const hasBumper = picked.some((m) => m.narrativeRole === 'bumper');
      const raw = dedupeOverlappingMoments(hasBumper ? picked : [...picked, ...requiredBumperPool]);
      const finalMoments = trimCandidateMomentsToBudget(raw, spec.constraints.maxDurationSec, analysisMap);
      const warns: string[] = [];
      const score = scoreStoryCandidate(finalMoments, safeHook, spec, duplicateIds, warns);
      candidates.push({
        candidateId: 'story-ai-director',
        title: spec.editorialConcepts[0]?.title || `Alur Utama AI (${spec.detectedGenre ?? spec.mode})`,
        template: spec.editorialConcepts.length > 0 ? 'brief_custom' : genreTemplate,
        summary: aiStoryArc || 'Urutan adegan disusun langsung oleh AI Vision Director sesuai brief dan dialog.',
        storyArc: aiStoryArc || finalMoments.map((m) => m.narrativeRole).join(' → '),
        hookText: safeHook,
        momentIds: finalMoments.map((m) => m.momentId),
        moments: finalMoments,
        estimatedDurationSec: sumDur(finalMoments),
        score,
        warnings: warns,
        aiRationale: aiStoryArc || 'Alur dipilih AI Vision berdasarkan kesesuaian visual, dialog, dan tujuan konten.',
        provenance: semanticIndex.builtWith,
      });
    }
  }

  // Candidate 2: Cold Open Peak → Context Setup → Reaction/Payoff → Bumper
  if (bodyPool.length > 0) {
    const byHook = [...bodyPool].sort((a, b) => b.hookPotential - a.hookPotential || b.energy - a.energy);
    const bestHookMoment = byHook[0];
    const setupMoments = bodyPool
      .filter((m) => m.momentId !== bestHookMoment.momentId && m.narrativeRole === 'setup')
      .sort((a, b) => a.sourceStart - b.sourceStart);
    const payoffMoments = bodyPool
      .filter(
        (m) =>
          m.momentId !== bestHookMoment.momentId &&
          (m.narrativeRole === 'reaction' || m.narrativeRole === 'climax')
      )
      .sort((a, b) => b.emotionalIntensity - a.emotionalIntensity);
    const rawCold = dedupeOverlappingMoments([
      bestHookMoment,
      ...setupMoments.slice(0, 2),
      ...payoffMoments.slice(0, 2),
      ...requiredBumperPool,
    ]);
    const coldMoments = trimCandidateMomentsToBudget(rawCold, spec.constraints.maxDurationSec, analysisMap);
    const warns: string[] = [];
    const coldScore = scoreStoryCandidate(coldMoments, safeHook, spec, duplicateIds, warns);
    candidates.push({
      candidateId: 'story-cold-open',
      title: 'Cold Open → Konteks → Payoff',
      template: genreTemplate === 'brief_custom' ? 'cold_open_arc' : genreTemplate,
      summary: 'Membuka dengan momen energi tertinggi, memberi konteks singkat, lalu menutup dengan reaksi/puncak.',
      storyArc: coldMoments.map((m) => m.narrativeRole).join(' → '),
      hookText: safeHook,
      momentIds: coldMoments.map((m) => m.momentId),
      moments: coldMoments,
      estimatedDurationSec: sumDur(coldMoments),
      score: coldScore,
      warnings: warns,
      aiRationale: `Disusun lokal untuk genre ${spec.detectedGenre ?? spec.mode} memakai template ${genreTemplate} agar langsung menarik perhatian di awal.`,
      provenance: 'deterministic',
    });
  }

  // Candidate 3: Chronological Narrative (preserves full natural conversational order)
  if (bodyPool.length > 0) {
    const assetNameMap = new Map<string, string>();
    analysisMap?.forEach((a, id) => assetNameMap.set(id, a.name));
    const chronological = [...bodyPool].sort((a, b) => {
      const nameA = (assetNameMap.get(a.assetId) ?? a.assetId).toLowerCase();
      const nameB = (assetNameMap.get(b.assetId) ?? b.assetId).toLowerCase();
      const assetCmp = nameA.localeCompare(nameB, undefined, { numeric: true });
      return assetCmp !== 0 ? assetCmp : a.sourceStart - b.sourceStart;
    });
    const rawChrono = dedupeOverlappingMoments([...chronological.slice(0, 6), ...requiredBumperPool]);
    const chronoMoments = trimCandidateMomentsToBudget(rawChrono, spec.constraints.maxDurationSec, analysisMap);
    const warns: string[] = [];
    const chronoScore = scoreStoryCandidate(chronoMoments, safeHook, spec, duplicateIds, warns);
    candidates.push({
      candidateId: 'story-chronological',
      title: 'Alur Kronologis Natural',
      template:
        spec.detectedGenre === 'interview'
          ? 'interview_qa'
          : spec.detectedGenre === 'education' || spec.detectedGenre === 'webinar'
            ? 'educational_breakdown'
            : spec.detectedGenre === 'event'
              ? 'event_recap'
              : spec.mode === 'podcast'
                ? 'question_answer'
                : 'narrative_recap',
      summary: 'Menjaga urutan kronologis percakapan/adegan agar konteks asli tidak pernah terpotong.',
      storyArc: chronoMoments.map((m) => m.narrativeRole).join(' → '),
      hookText: safeHook,
      momentIds: chronoMoments.map((m) => m.momentId),
      moments: chronoMoments,
      estimatedDurationSec: sumDur(chronoMoments),
      score: chronoScore,
      warnings: warns,
      aiRationale: 'Menjaga urutan asli pembicaraan atau peristiwa agar informasi dan alur logika tetap utuh.',
      provenance: 'deterministic',
    });
  }

  // Fallback empty candidate safeguard
  if (candidates.length === 0) {
    const emptyMoments = [...requiredBumperPool];
    candidates.push({
      candidateId: 'story-empty',
      title: 'Tidak ada momen video valid',
      template: 'cold_open_arc',
      summary: 'Belum ada klip video yang bisa dirangkai.',
      storyArc: '',
      hookText: safeHook,
      momentIds: emptyMoments.map((m) => m.momentId),
      moments: emptyMoments,
      estimatedDurationSec: sumDur(emptyMoments),
      score: scoreStoryCandidate(emptyMoments, safeHook, spec, duplicateIds, ['Upload minimal 1 klip video.']),
      warnings: ['Upload minimal 1 klip video.'],
      aiRationale: 'Belum tersedia momen video valid untuk dirangkai.',
      provenance: 'fallback',
    });
  }

  // Sort by weighted total (with user override support when switching storyline!)
  candidates.sort((a, b) => b.score.weightedTotal - a.score.weightedTotal);
  const selected =
    (input.preferredCandidateId
      ? candidates.find((c) => c.candidateId === input.preferredCandidateId)
      : undefined) ?? candidates[0];

  const selectionReason = input.preferredCandidateId
    ? `Dipilih manual oleh pengguna (${selected.title}).`
    : `Skor tertinggi ${selected.score.weightedTotal}/100 (kepatuhan brief ${selected.score.briefCompliance}/100, koherensi ${selected.score.storyCoherence}/100, hook ${selected.score.hookStrength}/100).`;

  return {
    selectedCandidateId: selected.candidateId,
    candidates,
    selected,
    selectionReason,
    builtWith: selected.provenance,
  };
}
