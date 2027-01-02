import { composeFullCaption } from '../../utils/briefEngine';
import { scoreHookText } from '../../utils/localSmartAnalyzer';
import { scrubBannedWords } from '../../utils/overlayStyles';
import type {
  MasterEDL,
  ProcessingProvenance,
  ProductionBriefSpec,
  QCFinding,
  QualityScoreReport,
  RenderExecutionResult,
  VideoQCReport,
} from '../types';

export interface CritiqueRenderInput {
  edl: MasterEDL;
  spec: ProductionBriefSpec;
  renderResult: RenderExecutionResult | null;
  revisionIndex: number;
  aiCritic?: (payload: {
    briefSummary: string;
    hookText: string;
    caption: string;
    durationSec: number;
    framesBase64: string[];
  }) => Promise<Array<Partial<QCFinding>>>;
}

function makeFinding(partial: Omit<QCFinding, 'issueId'> & { issueId: string }): QCFinding {
  return partial;
}

/**
 * Engine 08 entry point: inspects BOTH actual rendered output (video frames,
 * container header, duration, decoded audio RMS/clipping/silence) AND mandatory
 * brief compliance rules. Never marks uninspected checks as PASS.
 */
export async function critiqueRenderedVideo(
  input: CritiqueRenderInput
): Promise<VideoQCReport> {
  const { edl, spec, renderResult, revisionIndex } = input;
  const { constraints } = spec;
  const findings: QCFinding[] = [];
  const fullCaption = composeFullCaption(edl.caption, edl.hashtags);
  const effectiveDur = renderResult?.inspection.measuredDurationSec ?? edl.totalDurationSec;

  // 1. Duration compliance (mandatory)
  if (effectiveDur > constraints.maxDurationSec + 0.5) {
    findings.push(
      makeFinding({
        issueId: 'qc-duration-over',
        status: 'FAIL',
        severity: 'critical',
        category: 'brief_compliance',
        timestamp: constraints.maxDurationSec,
        evidence: `Durasi terukur ${effectiveDur.toFixed(1)}s > batas ${constraints.maxDurationSec}s`,
        explanation: 'Video melewati batas durasi maksimum dari brief campaign.',
        suggestedCorrection: 'Pangkas klip setup berenergi rendah tanpa memotong bumper akhir.',
        affectedEDLItems: edl.items.filter((i) => i.narrativeRole === 'setup').map((i) => i.edlItemId),
        confidence: 1,
        mandatory: true,
        source: 'deterministic',
      })
    );
  } else if (effectiveDur < constraints.minDurationSec - 0.8) {
    findings.push(
      makeFinding({
        issueId: 'qc-duration-under',
        status: 'WARNING',
        severity: 'major',
        category: 'brief_compliance',
        timestamp: effectiveDur,
        evidence: `Durasi terukur ${effectiveDur.toFixed(1)}s < target minimum ${constraints.minDurationSec}s`,
        explanation: 'Video lebih pendek dari target durasi minimum brief.',
        suggestedCorrection: 'Tambahkan momen setup atau reaksi relevan dari bahan upload.',
        affectedEDLItems: [],
        confidence: 0.95,
        mandatory: false,
        source: 'deterministic',
      })
    );
  } else {
    findings.push(
      makeFinding({
        issueId: 'qc-duration-ok',
        status: 'PASS',
        severity: 'info',
        category: 'brief_compliance',
        timestamp: null,
        evidence: `Durasi ${effectiveDur.toFixed(1)}s (target ${constraints.minDurationSec}–${constraints.maxDurationSec}s)`,
        explanation: 'Durasi video sesuai batas brief.',
        suggestedCorrection: '',
        affectedEDLItems: [],
        confidence: 1,
        mandatory: true,
        source: 'deterministic',
      })
    );
  }

  // 2. Bumper ending check (mandatory if required)
  const hasBumper = edl.items.some((i) => i.category === 'bumper');
  const bumperIsLast = edl.items.length > 0 && edl.items[edl.items.length - 1].category === 'bumper';
  if (constraints.requireBumperEnding) {
    if (!hasBumper) {
      findings.push(
        makeFinding({
          issueId: 'qc-bumper-missing',
          status: 'FAIL',
          severity: 'critical',
          category: 'ending_quality',
          timestamp: null,
          evidence: 'Tidak ada klip bumper di akhir EDL.',
          explanation: 'Brief mewajibkan bumper/ending resmi tetapi aset belum terpasang.',
          suggestedCorrection: 'Upload video bumper wajib lalu jalankan ulang produksi.',
          affectedEDLItems: [],
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    } else if (!bumperIsLast) {
      findings.push(
        makeFinding({
          issueId: 'qc-bumper-order',
          status: 'FAIL',
          severity: 'critical',
          category: 'ending_quality',
          timestamp: null,
          evidence: 'Bumper bukan berada di posisi terakhir.',
          explanation: 'Aturan ending wajib dilanggar karena ada klip setelah bumper.',
          suggestedCorrection: 'Pindahkan bumper ke urutan paling akhir tanpa memotongnya.',
          affectedEDLItems: edl.items.filter((i) => i.category === 'bumper').map((i) => i.edlItemId),
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    } else {
      findings.push(
        makeFinding({
          issueId: 'qc-bumper-ok',
          status: 'PASS',
          severity: 'info',
          category: 'ending_quality',
          timestamp: edl.items[edl.items.length - 1].seqStart,
          evidence: 'Bumper berada utuh di akhir urutan.',
          explanation: 'Urutan ending mematuhi brief.',
          suggestedCorrection: '',
          affectedEDLItems: [],
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    }
  }

  // 3. Required hashtags (mandatory)
  if (constraints.requiredHashtags.length > 0) {
    const lowerCap = fullCaption.toLowerCase();
    const missingTags = constraints.requiredHashtags.filter(
      (t) => !lowerCap.includes(t.toLowerCase())
    );
    if (missingTags.length > 0) {
      findings.push(
        makeFinding({
          issueId: 'qc-hashtags-missing',
          status: 'FAIL',
          severity: 'critical',
          category: 'brief_compliance',
          timestamp: null,
          evidence: `Hashtag belum ada: ${missingTags.join(' ')}`,
          explanation: 'Caption belum memuat semua hashtag wajib campaign.',
          suggestedCorrection: 'Tambahkan seluruh hashtag wajib ke caption publikasi.',
          affectedEDLItems: [],
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    } else {
      findings.push(
        makeFinding({
          issueId: 'qc-hashtags-ok',
          status: 'PASS',
          severity: 'info',
          category: 'brief_compliance',
          timestamp: null,
          evidence: `${constraints.requiredHashtags.length} hashtag wajib terpasang.`,
          explanation: 'Semua hashtag wajib tersedia di caption.',
          suggestedCorrection: '',
          affectedEDLItems: [],
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    }
  }

  // 4. Banned words check (mandatory)
  if (constraints.bannedWords.length > 0) {
    const checkAll = `${edl.hookText} ${fullCaption} ${edl.subtitles.map((s) => s.text).join(' ')}`;
    const scrubbed = scrubBannedWords(checkAll, constraints.bannedWords);
    if (scrubbed.removed.length > 0) {
      findings.push(
        makeFinding({
          issueId: 'qc-banned-words',
          status: 'FAIL',
          severity: 'critical',
          category: 'brief_compliance',
          timestamp: null,
          evidence: `Ditemukan kata terlarang: ${scrubbed.removed.join(', ')}`,
          explanation: 'Teks hook/caption/subtitle masih mengandung kata atau akun terlarang.',
          suggestedCorrection: 'Hapus seluruh kata terlarang secara otomatis dari hook, caption, dan subtitle.',
          affectedEDLItems: [],
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    }
  }

  // 5. CTA & Hook keyword check (full phrase OR >=60% key-token overlap, matching briefEngine)
  if (constraints.requiredCta.trim()) {
    const captionLower = fullCaption.toLowerCase();
    const ctaTarget = constraints.requiredCta.trim().toLowerCase();
    const ctaTokens = ctaTarget.split(/\s+/).filter((t) => t.length > 3);
    const hasCtaText =
      captionLower.includes(ctaTarget) ||
      (ctaTokens.length > 0 &&
        ctaTokens.filter((t) => captionLower.includes(t)).length >=
          Math.max(2, Math.ceil(ctaTokens.length * 0.6)));
    const hasCtaCard = edl.direction.motionGraphics.showCtaEndCard && Boolean(edl.ctaBannerText.trim());
    if (!hasCtaText || !hasCtaCard) {
      findings.push(
        makeFinding({
          issueId: 'qc-cta-missing',
          status: 'FAIL',
          severity: 'major',
          category: 'cta_presence',
          timestamp: Math.max(0, edl.bodyDurationSec - 4),
          evidence: `CTA caption=${hasCtaText ? 'ada' : 'hilang'}, kartu CTA=${hasCtaCard ? 'aktif' : 'nonaktif'}`,
          explanation: 'CTA wajib campaign belum tampil lengkap di caption dan end-card.',
          suggestedCorrection: 'Aktifkan kartu CTA sebelum bumper dan sertakan CTA wajib di caption.',
          affectedEDLItems: [],
          confidence: 0.95,
          mandatory: true,
          source: 'deterministic',
        })
      );
    }
  }

  if (constraints.requiredHookKeywords.length > 0) {
    const hasKw = constraints.requiredHookKeywords.some((kw) =>
      edl.hookText.toLowerCase().includes(kw.toLowerCase())
    );
    if (!hasKw) {
      findings.push(
        makeFinding({
          issueId: 'qc-hook-keyword',
          status: 'FAIL',
          severity: 'major',
          category: 'opening_hook',
          timestamp: 0,
          evidence: `Hook "${edl.hookText}" belum memuat kata kunci: ${constraints.requiredHookKeywords.join(', ')}`,
          explanation: 'Hook pembuka belum memenuhi syarat kata kunci wajib dari master brief.',
          suggestedCorrection: 'Sisipkan kata kunci wajib secara alami di hook pembuka.',
          affectedEDLItems: edl.items.slice(0, 1).map((i) => i.edlItemId),
          confidence: 0.95,
          mandatory: true,
          source: 'deterministic',
        })
      );
    }
  }

  // 6. Opening Hook quality (subjective estimate)
  const hookScore = scoreHookText(edl.hookText).score;
  findings.push(
    makeFinding({
      issueId: 'qc-hook-strength',
      status: hookScore >= 72 ? 'PASS' : hookScore >= 52 ? 'WARNING' : 'WARNING',
      severity: hookScore >= 72 ? 'info' : 'minor',
      category: 'opening_hook',
      timestamp: 0,
      evidence: `Skor struktur teks hook: ${hookScore}/100 (estimasi)`,
      explanation:
        hookScore >= 72
          ? 'Hook singkat dan memiliki pemicu rasa penasaran.'
          : 'Hook bisa diperkuat agar lebih cepat menghentikan scroll.',
      suggestedCorrection: hookScore >= 72 ? '' : 'Persingkat hook menjadi 4–10 kata dengan kontras jelas.',
      affectedEDLItems: edl.items.slice(0, 1).map((i) => i.edlItemId),
      confidence: 0.72,
      mandatory: false,
      source: 'deterministic',
    })
  );

  // 7. Subtitle sync & readability checks
  const overflowSubs = edl.subtitles.filter((s) => s.text.length > 42 || s.end - s.start < 0.45);
  if (overflowSubs.length > 0) {
    findings.push(
      makeFinding({
        issueId: 'qc-sub-readability',
        status: 'WARNING',
        severity: 'minor',
        category: 'subtitle_readability',
        timestamp: overflowSubs[0].start,
        evidence: `${overflowSubs.length} baris subtitle terlalu panjang (>42 karakter) atau terlalu singkat (<0.45s).`,
        explanation: 'Baris subtitle yang terlalu padat sulit dibaca pada layar ponsel.',
        suggestedCorrection: 'Pecah subtitle menjadi chunk 2–3 kata dengan durasi minimum 0.55 detik.',
        affectedEDLItems: [],
        confidence: 0.9,
        mandatory: false,
        source: 'deterministic',
      })
    );
  }
  const lateSubs = edl.subtitles.filter((s) => s.end > edl.bodyDurationSec + 0.25);
  if (lateSubs.length > 0) {
    findings.push(
      makeFinding({
        issueId: 'qc-sub-bumper-overlap',
        status: 'WARNING',
        severity: 'major',
        category: 'subtitle_sync',
        timestamp: lateSubs[0].start,
        evidence: `${lateSubs.length} subtitle melewati batas body (${edl.bodyDurationSec.toFixed(1)}s).`,
        explanation: 'Subtitle berisiko menumpuk di atas bumper penutup.',
        suggestedCorrection: 'Potong/sesuaikan subtitle agar berhenti sebelum bumper dimulai.',
        affectedEDLItems: [],
        confidence: 0.95,
        mandatory: false,
        source: 'deterministic',
      })
    );
  }

  // 8. ACTUAL rendered technical & audio QC (never fake PASS when uninspected!)
  let inspectedRenderedOutput = false;
  if (!renderResult) {
    findings.push(
      makeFinding({
        issueId: 'qc-render-not-verified',
        status: 'NOT_VERIFIABLE',
        severity: 'info',
        category: 'technical_integrity',
        timestamp: null,
        evidence: 'File render akhir belum tersedia untuk diinspeksi.',
        explanation: 'Kualitas frame, codec, dan clipping audio aktual belum dapat diverifikasi.',
        suggestedCorrection: 'Jalankan render MP4 untuk inspeksi pasca-render penuh.',
        affectedEDLItems: [],
        confidence: 0,
        mandatory: false,
        source: 'deterministic',
      })
    );
  } else {
    const ins = renderResult.inspection;
    inspectedRenderedOutput = ins.playableInBrowser;

    if (!ins.extensionMatchesContainer && ins.containerFormat !== 'unknown') {
      findings.push(
        makeFinding({
          issueId: 'qc-container-mismatch',
          status: 'FAIL',
          severity: 'critical',
          category: 'technical_integrity',
          timestamp: null,
          evidence: `Kontainer ${ins.containerFormat} vs ekstensi ${renderResult.extension}`,
          explanation: 'Format file aktual tidak sesuai ekstensi output.',
          suggestedCorrection: 'Gunakan ekstensi sesuai kontainer asli hasil encode.',
          affectedEDLItems: [],
          confidence: 1,
          mandatory: true,
          source: 'deterministic',
        })
      );
    }

    if (!ins.playableInBrowser) {
      findings.push(
        makeFinding({
          issueId: 'qc-playback-fail',
          status: 'NOT_VERIFIABLE',
          severity: 'major',
          category: 'technical_integrity',
          timestamp: null,
          evidence: ins.errors[0] || 'Browser tidak dapat memverifikasi pemutaran Blob render.',
          explanation: 'Validasi visual frame tidak selesai dijalankan.',
          suggestedCorrection: 'Coba render ulang menggunakan mode fallback MediaRecorder atau Chrome desktop.',
          affectedEDLItems: [],
          confidence: 0.4,
          mandatory: false,
          source: 'deterministic',
        })
      );
    } else {
      if ((ins.blackFrameRatio ?? 0) >= 0.4) {
        findings.push(
          makeFinding({
            issueId: 'qc-black-frames',
            status: 'FAIL',
            severity: 'critical',
            category: 'technical_integrity',
            timestamp: 0,
            evidence: `${Math.round((ins.blackFrameRatio ?? 0) * 100)}% frame sampel hitam.`,
            explanation: 'Banyak frame render berwarna hitam atau gagal tergambar.',
            suggestedCorrection: 'Gunakan transisi crossfade lembut dan periksa kecerahan klip sumber.',
            affectedEDLItems: edl.items.map((i) => i.edlItemId),
            confidence: 0.92,
            mandatory: true,
            source: 'deterministic',
          })
        );
      } else {
        findings.push(
          makeFinding({
            issueId: 'qc-visual-integrity-ok',
            status: 'PASS',
            severity: 'info',
            category: 'technical_integrity',
            timestamp: null,
            evidence: `${ins.sampledFrameCount} frame diperiksa, resolusi ${ins.measuredWidth}x${ins.measuredHeight}, ketajaman rata-rata ${ins.avgSharpness ?? '-'}.`,
            explanation: 'Hasil render dapat diputar bersih tanpa dominasi frame hitam.',
            suggestedCorrection: '',
            affectedEDLItems: [],
            confidence: 0.9,
            mandatory: false,
            source: 'deterministic',
          })
        );
      }
      if (ins.freezeFrameDetected) {
        findings.push(
          makeFinding({
            issueId: 'qc-freeze-frame',
            status: 'WARNING',
            severity: 'major',
            category: 'transition_quality',
            timestamp: null,
            evidence: 'Mayoritas frame sampel berurutan terlihat identik.',
            explanation: 'Kemungkinan terjadi freeze frame saat perekaman/encoding.',
            suggestedCorrection: 'Kurangi beban efek/transisi atau render ulang pada 30 FPS.',
            affectedEDLItems: [],
            confidence: 0.78,
            mandatory: false,
            source: 'deterministic',
          })
        );
      }
    }

    if (ins.audioVerified) {
      if ((ins.audioClippingRatio ?? 0) > 0.005) {
        findings.push(
          makeFinding({
            issueId: 'qc-audio-clipping',
            status: 'WARNING',
            severity: 'major',
            category: 'audio_balance',
            timestamp: null,
            evidence: `Peak ${ins.audioPeak}, clipping ${(ins.audioClippingRatio! * 100).toFixed(2)}%`,
            explanation: 'Sinyal audio terlalu panas dan berisiko terdengar pecah.',
            suggestedCorrection: 'Turunkan gain dialog sedikit dan kecilkan volume BGM.',
            affectedEDLItems: edl.items.filter((i) => i.category !== 'bumper').map((i) => i.edlItemId),
            confidence: 0.95,
            mandatory: false,
            source: 'deterministic',
          })
        );
      } else if ((ins.audioSilenceRatio ?? 0) >= 0.85) {
        findings.push(
          makeFinding({
            issueId: 'qc-audio-silent',
            status: 'WARNING',
            severity: 'major',
            category: 'dialogue_clarity',
            timestamp: null,
            evidence: `${Math.round((ins.audioSilenceRatio ?? 0) * 100)}% audio sampel hening.`,
            explanation: 'Hasil render hampir tidak memiliki suara terdengar.',
            suggestedCorrection: 'Pastikan klip sumber memiliki audio dan gain tidak 0.',
            affectedEDLItems: edl.items.map((i) => i.edlItemId),
            confidence: 0.9,
            mandatory: false,
            source: 'deterministic',
          })
        );
      } else {
        findings.push(
          makeFinding({
            issueId: 'qc-audio-ok',
            status: 'PASS',
            severity: 'info',
            category: 'audio_balance',
            timestamp: null,
            evidence: `RMS ${ins.audioRmsDb} dBFS, peak ${ins.audioPeak}`,
            explanation: 'Level audio hasil render seimbang tanpa clipping berarti.',
            suggestedCorrection: '',
            affectedEDLItems: [],
            confidence: 0.92,
            mandatory: false,
            source: 'deterministic',
          })
        );
      }
    } else {
      findings.push(
        makeFinding({
          issueId: 'qc-audio-unverified',
          status: 'NOT_VERIFIABLE',
          severity: 'info',
          category: 'audio_balance',
          timestamp: null,
          evidence: 'Audio hasil render belum dapat didecode.',
          explanation: 'Level RMS dan clipping tidak bisa diverifikasi otomatis.',
          suggestedCorrection: 'Periksa audio secara manual melalui pemutar preview.',
          affectedEDLItems: [],
          confidence: 0,
          mandatory: false,
          source: 'deterministic',
        })
      );
    }
  }

  // 9. Optional real Gemini Vision critique over ACTUAL sampled rendered frames
  let criticProvenance: ProcessingProvenance = 'deterministic';
  if (
    input.aiCritic &&
    renderResult?.inspection.sampledFramesBase64 &&
    renderResult.inspection.sampledFramesBase64.length >= 2
  ) {
    try {
      const aiFindings = await input.aiCritic({
        briefSummary: `${spec.title} | Durasi ${constraints.minDurationSec}-${constraints.maxDurationSec}s | CTA: ${constraints.requiredCta}`,
        hookText: edl.hookText,
        caption: fullCaption,
        durationSec: effectiveDur,
        framesBase64: renderResult.inspection.sampledFramesBase64.slice(0, 8),
      });
      if (aiFindings.length > 0) {
        criticProvenance = 'ai';
        aiFindings.forEach((f, idx) => {
          if (!f.explanation) return;
          findings.push({
            issueId: `qc-ai-${idx + 1}`,
            status: f.status ?? 'WARNING',
            severity: f.severity ?? 'minor',
            category: f.category ?? 'visual_framing',
            timestamp: typeof f.timestamp === 'number' ? f.timestamp : null,
            evidence: f.evidence || 'Inspeksi visual Gemini atas frame hasil render.',
            explanation: f.explanation,
            suggestedCorrection: f.suggestedCorrection || '',
            affectedEDLItems: Array.isArray(f.affectedEDLItems) ? f.affectedEDLItems : [],
            confidence: typeof f.confidence === 'number' ? f.confidence : 0.72,
            mandatory: false,
            source: 'ai',
          });
        });
      }
    } catch (criticErr) {
      findings.push({
        issueId: 'qc-ai-critic-unavailable',
        status: 'WARNING',
        severity: 'minor',
        category: 'technical_integrity',
        timestamp: null,
        evidence: criticErr instanceof Error ? criticErr.message.slice(0, 120) : 'Endpoint kritik AI gagal merespons.',
        explanation: 'Kritik visual AI tidak tersedia pada proses ini — penilaian memakai inspeksi teknis & aturan lokal saja.',
        suggestedCorrection: 'Periksa koneksi atau konfigurasi GEMINI_API_KEY lalu ulangi QC bila diperlukan.',
        affectedEDLItems: [],
        confidence: 0.9,
        mandatory: false,
        source: 'deterministic',
      });
      criticProvenance = 'fallback';
    }
  }

  // Compute strictly separated scores
  const mandatoryItems = findings.filter((f) => f.mandatory && f.status !== 'NOT_VERIFIABLE');
  const mandatoryFails = mandatoryItems.filter((f) => f.status === 'FAIL');
  const mandatoryComplianceScore =
    mandatoryItems.length === 0
      ? 100
      : Math.round(((mandatoryItems.length - mandatoryFails.length) / mandatoryItems.length) * 100);
  const mandatoryPassed = mandatoryFails.length === 0;

  let techScore = 95;
  for (const f of findings) {
    if (f.category !== 'technical_integrity' && f.category !== 'audio_balance' && f.category !== 'subtitle_sync') continue;
    if (f.status === 'FAIL') techScore -= 35;
    else if (f.status === 'WARNING') techScore -= 12;
  }
  if (!inspectedRenderedOutput) techScore = Math.min(techScore, 75);
  techScore = Math.max(0, Math.min(100, techScore));

  const bodyItems = edl.items.filter((i) => i.category !== 'bumper');
  const lastBodyItem = bodyItems[bodyItems.length - 1];
  const hasHookRole = bodyItems.some((i) => i.narrativeRole === 'hook');
  const hasSetupRole = bodyItems.some((i) => i.narrativeRole === 'setup');
  const hasPayoffRole = bodyItems.some((i) => i.narrativeRole === 'reaction' || i.narrativeRole === 'climax');
  const roleVarietyCount = (hasHookRole ? 1 : 0) + (hasSetupRole ? 1 : 0) + (hasPayoffRole ? 1 : 0);
  const hasCleanEnding =
    Boolean(lastBodyItem) &&
    (lastBodyItem.narrativeRole === 'climax' ||
      lastBodyItem.narrativeRole === 'reaction' ||
      lastBodyItem.narrativeRole === 'cta' ||
      Boolean(constraints.requiredCta && edl.direction.motionGraphics.showCtaEndCard));
  const endingScore = constraints.requireBumperEnding
    ? bumperIsLast
      ? 92
      : 35
    : bumperIsLast || hasCleanEnding
      ? 84
      : 58;
  const subRatio =
    bodyItems.length === 0
      ? 0
      : Math.min(1, edl.subtitles.length / Math.max(2, Math.ceil(effectiveDur / 4)));
  const durDeltaRatio =
    constraints.idealDurationSec > 0
      ? Math.abs(effectiveDur - constraints.idealDurationSec) / constraints.idealDurationSec
      : 0;
  const creativeBreakdown = {
    hook: edl.hookText.trim().length > 0 ? hookScore : Math.min(hookScore, 42),
    storytelling:
      bodyItems.length === 0
        ? 0
        : Math.min(92, 34 + roleVarietyCount * 16 + (bodyItems.length >= 2 ? 10 : 0)),
    pacing: Math.max(35, Math.min(92, Math.round(90 - durDeltaRatio * 55))),
    emotionalEngagement: hasPayoffRole ? 78 : bodyItems.length >= 2 ? 56 : 42,
    clarity:
      edl.subtitles.length === 0
        ? 38
        : overflowSubs.length === 0
          ? Math.round(52 + subRatio * 40)
          : Math.round(44 + subRatio * 26),
    ending: endingScore,
  };
  const creativeQualityScore = Math.round(
    (creativeBreakdown.hook +
      creativeBreakdown.storytelling +
      creativeBreakdown.pacing +
      creativeBreakdown.emotionalEngagement +
      creativeBreakdown.clarity +
      creativeBreakdown.ending) /
      6
  );

  const blockingReasons = mandatoryFails.map((f) => f.explanation);
  const hasMajorWarnings = findings.some((f) => f.status === 'WARNING' && f.severity === 'major');
  const publicationStatus: QualityScoreReport['publicationStatus'] = !mandatoryPassed
    ? 'BLOCKED'
    : hasMajorWarnings || !inspectedRenderedOutput
      ? 'READY_WITH_WARNINGS'
      : 'READY';

  const scores: QualityScoreReport = {
    mandatoryComplianceScore,
    mandatoryPassed,
    technicalQualityScore: techScore,
    creativeQualityScore,
    creativeBreakdown,
    viralEstimateLabel: `Estimasi kualitas kreatif internal: ${creativeQualityScore}/100 (bukan jaminan virality)`,
    publicationReady: publicationStatus === 'READY' || publicationStatus === 'READY_WITH_WARNINGS',
    publicationStatus,
    blockingReasons,
  };

  const summary =
    publicationStatus === 'BLOCKED'
      ? `Publikasi diblokir: ${blockingReasons.length} pelanggaran wajib (${mandatoryFails.map((f) => f.issueId).join(', ')}).`
      : publicationStatus === 'READY_WITH_WARNINGS'
        ? `Siap dengan catatan: kepatuhan ${mandatoryComplianceScore}/100, teknis ${techScore}/100.`
        : `Siap publikasi: seluruh pemeriksaan wajib lulus (kepatuhan ${mandatoryComplianceScore}/100, teknis ${techScore}/100).`;

  return {
    reportId: `qc-${Date.now()}-r${revisionIndex}`,
    revisionIndex,
    inspectedRenderedOutput,
    criticProvenance,
    findings,
    scores,
    summary,
    createdAt: Date.now(),
  };
}
