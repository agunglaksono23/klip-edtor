import type { MediaAsset, SequenceProject } from '../../types/clip';
import { composeFullCaption, generateSrtContent } from '../../utils/briefEngine';
import { captureBestCoverFrame } from '../../utils/localSmartAnalyzer';
import { enforceBriefCaption } from '../../utils/overlayStyles';
import type {
  MasterEDL,
  ProductionBriefSpec,
  PublicationPackage,
  RenderExecutionResult,
  RevisionRecord,
  StoryPlan,
  VideoQCReport,
} from '../types';

/**
 * Engine 10 entry point: compiles the complete brief-compliant publication package
 * (final MP4/WebM, thumbnail, caption, required vs suggested hashtags, CTA,
 * SRT, EDL JSON, QC report, revision history, and alternative storyline metadata).
 */
export async function buildPublicationPackage(input: {
  project: SequenceProject;
  assets: MediaAsset[];
  spec: ProductionBriefSpec;
  edl: MasterEDL;
  storyPlan: StoryPlan;
  renderResult: RenderExecutionResult | null;
  qcReport: VideoQCReport;
  revisions: RevisionRecord[];
  generateThumbnail?: boolean;
}): Promise<PublicationPackage> {
  const { project, assets, spec, edl, storyPlan, renderResult, qcReport, revisions } = input;
  const safeCaption = enforceBriefCaption(edl.caption || project.caption, spec.normalizedBrief);
  const reqTags = spec.constraints.requiredHashtags;
  const reqLower = new Set(reqTags.map((t) => t.toLowerCase()));
  const suggestedHashtags = edl.hashtags.filter((t) => !reqLower.has(t.toLowerCase()));
  const fullCaption = composeFullCaption(safeCaption, edl.hashtags);
  const durationSec = renderResult?.durationSec ?? edl.totalDurationSec;

  let thumbnailBlob: Blob | undefined;
  let thumbnailDataUrl: string | undefined;
  if (input.generateThumbnail !== false && typeof document !== 'undefined' && project.clips.length > 0) {
    try {
      const cover = await captureBestCoverFrame(project, assets, 720);
      if (cover) {
        thumbnailBlob = cover.blob;
        thumbnailDataUrl = cover.dataUrl;
      }
    } catch {
      // Optional thumbnail failure must never discard valid video package
    }
  }

  const alt = storyPlan.candidates.find((c) => c.candidateId !== storyPlan.selectedCandidateId);

  return {
    packageId: `pkg-${Date.now()}`,
    projectId: project.id,
    title: project.title,
    aspectRatio: edl.aspectRatio,
    durationSec: Number(durationSec.toFixed(2)),
    resolution: renderResult
      ? `${renderResult.width}x${renderResult.height}`
      : edl.aspectRatio === '9:16'
        ? '1080x1920'
        : edl.aspectRatio === '16:9'
          ? '1920x1080'
          : edl.aspectRatio === '4:5'
            ? '1080x1350'
            : '1080x1080',
    fps: renderResult?.fps ?? 30,
    containerFormat: renderResult ? renderResult.extension : 'none',
    audioInfo: {
      hasAudio: renderResult?.inspection.audioVerified ?? Boolean(edl.items.length > 0),
      rmsDb: renderResult?.inspection.audioRmsDb ?? null,
      peak: renderResult?.inspection.audioPeak ?? null,
      normalized: edl.direction.audioStrategy.normalizeLoudness,
      bgmUsed: Boolean(edl.bgmAssetId),
      duckingEnabled: edl.bgmDucking,
    },
    caption: safeCaption,
    fullCaption,
    requiredHashtags: reqTags,
    suggestedHashtags,
    cta: edl.ctaBannerText,
    hookText: edl.hookText,
    videoBlob: renderResult?.blob,
    videoSizeBytes: renderResult?.sizeBytes,
    thumbnailBlob,
    thumbnailDataUrl,
    srtContent: generateSrtContent(edl.subtitles, durationSec),
    edlJson: JSON.stringify(edl, null, 2),
    qcReport,
    revisions,
    briefSpec: spec,
    missingMaterials: spec.missingRequiredMaterials,
    alternativeCandidate: alt
      ? {
          candidateId: alt.candidateId,
          title: alt.title,
          storyArc: alt.storyArc,
          estimatedDurationSec: alt.estimatedDurationSec,
        }
      : undefined,
    generatedAt: Date.now(),
  };
}

export function formatQCReportText(pkg: PublicationPackage): string {
  const { qcReport, revisions } = pkg;
  const lines: string[] = [
    `=== LAPORAN QC & PUBLIKASI KLIP EDITOR 2.0 ===`,
    `Judul: ${pkg.title}`,
    `Format: ${pkg.containerFormat.toUpperCase()} | ${pkg.resolution} @ ${pkg.fps}fps | ${pkg.durationSec.toFixed(1)}s`,
    `Status Publikasi: ${qcReport.scores.publicationStatus}`,
    `Kepatuhan Wajib: ${qcReport.scores.mandatoryComplianceScore}/100 (${qcReport.scores.mandatoryPassed ? 'LULUS' : 'BLOKIR'})`,
    `Kualitas Teknis: ${qcReport.scores.technicalQualityScore}/100`,
    `Estimasi Kreatif: ${qcReport.scores.creativeQualityScore}/100 (bukan jaminan virality)`,
    `Inspeksi Render Aktual: ${qcReport.inspectedRenderedOutput ? 'YA' : 'BELUM TERVERIFIKASI'}`,
    `Jumlah Revisi Otomatis: ${revisions.length}`,
    '',
    '--- TEMUAN QC ---',
    ...qcReport.findings.map(
      (f) => `[${f.status}] (${f.category}${f.mandatory ? ' · WAJIB' : ''}) ${f.explanation} | Bukti: ${f.evidence}`
    ),
  ];
  if (pkg.missingMaterials.length > 0) {
    lines.push('', '--- BAHAN WAJIB BELUM LENGKAP ---');
    pkg.missingMaterials.forEach((m) => lines.push(`- ${m.label}: ${m.reason}`));
  }
  if (revisions.length > 0) {
    lines.push('', '--- RIWAYAT REVISI ---');
    revisions.forEach((r) => {
      lines.push(
        `Revisi #${r.revisionIndex}: kepatuhan ${r.beforeComplianceScore}→${r.afterComplianceScore ?? r.beforeComplianceScore}, teknis ${r.beforeTechnicalScore}→${r.afterTechnicalScore ?? r.beforeTechnicalScore} (${r.actions.map((a) => a.type).join(', ')})`
      );
    });
  }
  return lines.join('\n');
}
