import type { MediaAsset, SequenceProject } from '../../types/clip';
import { ensureHookContainsBriefKeyword } from '../../utils/briefEngine';
import {
  chunkSubtitlesForViral,
  enforceBriefCaption,
  scrubBannedWords,
} from '../../utils/overlayStyles';
import { generateTimelineProject, optimizeEDL, recalcEDLSequenceTimes } from '../editing/masterEDL';
import { critiqueRenderedVideo } from '../quality/videoCritic';
import type {
  MasterEDL,
  ProductionBriefSpec,
  QCFinding,
  RenderExecutionResult,
  RevisionAction,
  RevisionRecord,
  SelfRevisionOutcome,
  VideoQCReport,
} from '../types';

export function planRevisionActions(
  report: VideoQCReport,
  edl: MasterEDL
): RevisionAction[] {
  const actions: RevisionAction[] = [];
  const seenTypes = new Set<RevisionAction['type']>();

  const add = (
    finding: QCFinding,
    type: RevisionAction['type'],
    description: string,
    affectedEDLItems: string[] = finding.affectedEDLItems
  ) => {
    if (seenTypes.has(type)) return;
    seenTypes.add(type);
    actions.push({
      actionId: `act-${actions.length + 1}-${type}`,
      issueId: finding.issueId,
      type,
      description,
      affectedEDLItems,
      applied: false,
    });
  };

  for (const f of report.findings) {
    if (f.status !== 'FAIL' && f.status !== 'WARNING') continue;
    switch (f.issueId) {
      case 'qc-duration-over':
        add(f, 'trim_to_budget', 'Pangkas durasi setup berenergi rendah agar patuh maxDuration brief.');
        break;
      case 'qc-bumper-order':
        add(f, 'move_bumper_last', 'Pindahkan bumper ending ke urutan paling akhir tanpa dipotong.');
        break;
      case 'qc-hashtags-missing':
        add(f, 'fix_caption_and_hashtags', 'Lengkapi seluruh hashtag wajib ke caption.');
        break;
      case 'qc-banned-words':
        add(f, 'scrub_banned_words', 'Hapus seluruh kata/akun terlarang dari hook, caption, dan subtitle.');
        break;
      case 'qc-hook-keyword':
        add(f, 'ensure_hook_keyword', 'Sisipkan kata kunci wajib brief ke hook pembuka.');
        break;
      case 'qc-cta-missing':
        add(f, 'enable_cta_endcard', 'Aktifkan kartu CTA sebelum bumper dan sertakan CTA wajib di caption.');
        break;
      case 'qc-audio-clipping':
        add(f, 'adjust_audio_gain', 'Turunkan gain dialog 10% agar tidak clipping.');
        add(f, 'reduce_bgm_volume', 'Turunkan volume BGM agar dialog tetap jernih.');
        break;
      case 'qc-sub-readability':
      case 'qc-sub-bumper-overlap':
        add(f, 'fix_subtitle_overflow', 'Pecah ulang subtitle jadi chunk ringkas & potong sebelum bumper.');
        break;
      case 'qc-black-frames':
      case 'qc-freeze-frame':
        add(f, 'soften_transitions', 'Gunakan transisi crossfade ringan untuk stabilitas frame render.');
        break;
      default:
        if (f.category === 'visual_framing') {
          const fillBodyIds = edl.items
            .filter((i) => i.category !== 'bumper' && i.fitMode === 'fill')
            .map((i) => i.edlItemId);
          const fallbackIds =
            fillBodyIds.length > 0
              ? fillBodyIds
              : edl.items.filter((i) => i.category !== 'bumper').map((i) => i.edlItemId);
          add(
            f,
            'switch_fit_blur',
            'Ubah bingkai klip terdampak menjadi fit-blur agar wajah/subjek tidak terpotong.',
            f.affectedEDLItems.length > 0 ? f.affectedEDLItems : fallbackIds
          );
        }
        break;
    }
  }

  return actions;
}

export function applyRevisionActionsToEDL(
  edl: MasterEDL,
  actions: RevisionAction[],
  assets: MediaAsset[],
  spec: ProductionBriefSpec
): { edl: MasterEDL; appliedActions: RevisionAction[] } {
  let next: MasterEDL = {
    ...edl,
    items: edl.items.map((i) => ({ ...i })),
    subtitles: edl.subtitles.map((s) => ({ ...s })),
    hashtags: [...edl.hashtags],
    direction: {
      ...edl.direction,
      colorTreatment: { ...edl.direction.colorTreatment },
      framingStrategy: { ...edl.direction.framingStrategy },
      audioStrategy: { ...edl.direction.audioStrategy },
      motionGraphics: { ...edl.direction.motionGraphics },
      subtitleTreatment: { ...edl.direction.subtitleTreatment },
      hookTreatment: { ...edl.direction.hookTreatment },
    },
  };

  const appliedActions: RevisionAction[] = [];

  for (const act of actions) {
    let didApply = false;
    switch (act.type) {
      case 'trim_to_budget':
        next = optimizeEDL(next, assets, spec);
        didApply = true;
        break;
      case 'move_bumper_last': {
        if (!spec.constraints.requireBumperEnding) {
          didApply = false;
          break;
        }
        const sorted = [...next.items].sort((a, b) => {
          if (a.category === 'bumper' && b.category !== 'bumper') return 1;
          if (a.category !== 'bumper' && b.category === 'bumper') return -1;
          return a.order - b.order;
        });
        const timed = recalcEDLSequenceTimes(sorted);
        next = { ...next, items: timed.items, totalDurationSec: timed.totalDurationSec, bodyDurationSec: timed.bodyDurationSec };
        didApply = true;
        break;
      }
      case 'fix_caption_and_hashtags': {
        const hashtags = Array.from(new Set([...spec.constraints.requiredHashtags, ...next.hashtags].filter(Boolean)));
        next = {
          ...next,
          hashtags,
          caption: enforceBriefCaption(next.caption, spec.normalizedBrief),
        };
        didApply = true;
        break;
      }
      case 'scrub_banned_words': {
        next = {
          ...next,
          hookText: scrubBannedWords(next.hookText, spec.constraints.bannedWords).clean,
          caption: enforceBriefCaption(
            scrubBannedWords(next.caption, spec.constraints.bannedWords).clean,
            spec.normalizedBrief
          ),
          subtitles: next.subtitles
            .map((s) => ({ ...s, text: scrubBannedWords(s.text, spec.constraints.bannedWords).clean }))
            .filter((s) => s.text.length > 0),
        };
        didApply = true;
        break;
      }
      case 'ensure_hook_keyword': {
        next = {
          ...next,
          hookText: ensureHookContainsBriefKeyword(
            next.hookText,
            spec.normalizedBrief.recommendedHooks,
            spec.normalizedBrief
          ),
        };
        didApply = true;
        break;
      }
      case 'enable_cta_endcard': {
        next.direction.motionGraphics.showCtaEndCard = true;
        next.ctaBannerText = spec.constraints.requiredCta || next.ctaBannerText;
        next.caption = enforceBriefCaption(next.caption, spec.normalizedBrief);
        didApply = true;
        break;
      }
      case 'adjust_audio_gain': {
        next.items = next.items.map((item) =>
          item.category === 'bumper' ? item : { ...item, audioGain: Number(Math.max(0.6, item.audioGain * 0.9).toFixed(2)) }
        );
        didApply = true;
        break;
      }
      case 'reduce_bgm_volume': {
        next.bgmVolume = Number(Math.max(0.08, next.bgmVolume * 0.72).toFixed(2));
        next.direction.audioStrategy.bgmVolume = next.bgmVolume;
        didApply = true;
        break;
      }
      case 'fix_subtitle_overflow': {
        const chunked = chunkSubtitlesForViral(next.subtitles, 3)
          .filter((s) => s.start < next.bodyDurationSec - 0.15)
          .map((s) => ({ ...s, end: Number(Math.min(next.bodyDurationSec, s.end).toFixed(2)) }))
          .filter((s) => s.end > s.start + 0.15);
        next.subtitles = chunked;
        didApply = true;
        break;
      }
      case 'adjust_subtitle_position': {
        next.direction.subtitleTreatment.positionY = Math.min(0.76, Math.max(0.55, next.direction.subtitleTreatment.positionY));
        didApply = true;
        break;
      }
      case 'soften_transitions': {
        next.direction.transitionStrategy = 'crossfade';
        next.direction.framingStrategy.cutShake = false;
        next.items = next.items.map((i) =>
          i.category === 'bumper' ? i : { ...i, transitionIn: 'crossfade' }
        );
        didApply = true;
        break;
      }
      case 'switch_fit_blur': {
        const targets = new Set(act.affectedEDLItems);
        next.items = next.items.map((i) =>
          targets.has(i.edlItemId) && i.category !== 'bumper' ? { ...i, fitMode: 'fit-blur' } : i
        );
        didApply = true;
        break;
      }
    }
    appliedActions.push({ ...act, applied: didApply });
  }

  next.updatedAt = Date.now();
  return { edl: next, appliedActions };
}

export interface RunSelfRevisionOptions {
  initialEDL: MasterEDL;
  baseProject: SequenceProject;
  assets: MediaAsset[];
  spec: ProductionBriefSpec;
  initialRender: RenderExecutionResult | null;
  maxRevisions?: number;
  signal?: AbortSignal;
  rerender?: (project: SequenceProject, revisionIndex: number) => Promise<RenderExecutionResult | null>;
  aiCritic?: Parameters<typeof critiqueRenderedVideo>[0]['aiCritic'];
  onRevisionEvent?: (revisionIndex: number, actions: RevisionAction[], qc: VideoQCReport) => void;
}

/**
 * Engine 09 entry point: controlled self-revision feedback loop (default max 3 cycles).
 * Only touches issues identified by QC, prevents duplicate identical revision loops,
 * tracks before/after scores, and stops cleanly when all mandatory checks pass.
 */
export async function runSelfRevisionLoop(
  opts: RunSelfRevisionOptions
): Promise<SelfRevisionOutcome> {
  const maxRevisions = Math.max(0, Math.min(3, opts.maxRevisions ?? 3));
  let curEDL = opts.initialEDL;
  let curProject = generateTimelineProject(curEDL, opts.baseProject);
  let curRender = opts.initialRender;
  let curQC = await critiqueRenderedVideo({
    edl: curEDL,
    spec: opts.spec,
    renderResult: curRender,
    revisionIndex: 0,
    aiCritic: opts.aiCritic,
  });

  const revisions: RevisionRecord[] = [];
  const appliedSignatures = new Set<string>();
  let stoppedReason: SelfRevisionOutcome['stoppedReason'] = 'all_passed';

  for (let rev = 1; rev <= maxRevisions; rev++) {
    if (opts.signal?.aborted) {
      stoppedReason = 'cancelled';
      break;
    }

    const needsRevision =
      !curQC.scores.mandatoryPassed ||
      curQC.findings.some((f) => f.status === 'WARNING' && f.severity === 'major');
    if (!needsRevision) {
      stoppedReason = 'all_passed';
      break;
    }

    const planned = planRevisionActions(curQC, curEDL);
    if (planned.length === 0) {
      stoppedReason = 'no_actionable_fixes';
      break;
    }

    const sig = planned
      .map((a) => `${a.type}:${a.affectedEDLItems.join(',')}`)
      .sort()
      .join('|');
    if (appliedSignatures.has(sig)) {
      stoppedReason = 'duplicate_revision_prevented';
      break;
    }
    appliedSignatures.add(sig);

    const before = curQC.scores;
    const { edl: revisedEDL, appliedActions } = applyRevisionActionsToEDL(
      curEDL,
      planned,
      opts.assets,
      opts.spec
    );
    const revisedProject = generateTimelineProject(revisedEDL, opts.baseProject);

    // Re-render ONLY if a visual/audio fix requires re-encoding and renderer is available
    const needsRerender = appliedActions.some((a) =>
      [
        'trim_to_budget',
        'move_bumper_last',
        'adjust_audio_gain',
        'reduce_bgm_volume',
        'soften_transitions',
        'switch_fit_blur',
        'fix_subtitle_overflow',
        'adjust_subtitle_position',
        'enable_cta_endcard',
      ].includes(a.type)
    );

    let nextRender = curRender;
    if (needsRerender && opts.rerender) {
      nextRender = await opts.rerender(revisedProject, rev);
    }

    const nextQC = await critiqueRenderedVideo({
      edl: revisedEDL,
      spec: opts.spec,
      renderResult: nextRender,
      revisionIndex: rev,
      aiCritic: opts.aiCritic,
    });

    const after = nextQC.scores;
    const improved =
      after.mandatoryComplianceScore > before.mandatoryComplianceScore ||
      after.technicalQualityScore > before.technicalQualityScore ||
      after.creativeQualityScore > before.creativeQualityScore;

    revisions.push({
      revisionIndex: rev,
      signature: sig,
      actions: appliedActions,
      beforeComplianceScore: before.mandatoryComplianceScore,
      beforeTechnicalScore: before.technicalQualityScore,
      beforeCreativeScore: before.creativeQualityScore,
      afterComplianceScore: after.mandatoryComplianceScore,
      afterTechnicalScore: after.technicalQualityScore,
      afterCreativeScore: after.creativeQualityScore,
      improved,
      timestamp: Date.now(),
    });

    curEDL = revisedEDL;
    curProject = revisedProject;
    curRender = nextRender;
    curQC = nextQC;
    opts.onRevisionEvent?.(rev, appliedActions, nextQC);

    if (rev === maxRevisions && (!curQC.scores.mandatoryPassed || curQC.findings.some((f) => f.status === 'WARNING' && f.severity === 'major'))) {
      stoppedReason = 'max_revisions';
    }
  }

  return {
    finalEDL: curEDL,
    finalProject: curProject,
    finalRender: curRender,
    finalQC: curQC,
    revisions,
    stoppedReason,
  };
}
