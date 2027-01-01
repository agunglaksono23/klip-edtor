import type {
  CampaignBrief,
  MediaAsset,
  SequenceProject,
  TimelineClip,
  ViralStylePresetId,
} from '../types/clip';
import { enforceBriefCaption } from './overlayStyles';
import { getViralStylePreset, presetToProjectPatch } from './viralStyles';

const BATCH_PRESET_CYCLE: ViralStylePresetId[] = [
  'hormozi',
  'cinema-film',
  'ugc-affiliate',
  'gaming-hype',
  'clean-editorial',
];

const DEFAULT_ANGLE_HOOKS: Array<{ suffix: string; hookFallback: string; note: string }> = [
  {
    suffix: 'Varian A · Hook Langsung',
    hookFallback: 'Jangan skip bagian ini — fakta yang jarang orang tahu',
    note: 'Pace cepat & hook kontras tinggi untuk retensi 3 detik pertama',
  },
  {
    suffix: 'Varian B · Sinematik',
    hookFallback: 'Tonton sampai akhir, momen paling penting ada di detik terakhir',
    note: 'Nuansa visual sinematik dengan zoom halus',
  },
  {
    suffix: 'Varian C · Pertanyaan',
    hookFallback: 'Menurut kamu ini worth it atau terlalu berlebihan?',
    note: 'Memancing komentar dan interaksi tinggi',
  },
  {
    suffix: 'Varian D · Poin Cepat',
    hookFallback: 'Ringkasan paling penting dalam kurang dari 1 menit',
    note: 'Energi tinggi dengan highlight potongan padat',
  },
  {
    suffix: 'Varian E · Clean Editorial',
    hookFallback: 'Simpan dulu video ini sebelum lupa!',
    note: 'Tampilan bersih & mudah dibaca untuk audiens luas',
  },
];

function cloneClipsWithWindowShift(
  clips: TimelineClip[],
  assets: MediaAsset[],
  variantIndex: number
): { clips: TimelineClip[]; windowShifted: boolean } {
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  let windowShifted = false;
  const cloned = clips.map((clip, clipIdx) => {
    const isBumper = clip.category === 'bumper';
    if (isBumper) return { ...clip, id: `${clip.id}-b${variantIndex}-${clipIdx}` };

    const asset = assetMap.get(clip.assetId);
    const clipLen = Math.max(0.8, clip.endTime - clip.startTime);
    let nextStart = clip.startTime;
    let nextEnd = clip.endTime;

    // If source asset is significantly longer than this clip, sample a slightly shifted highlight slice
    // for later variants so creators get genuine multi-window A/B cuts from one long video.
    if (asset && variantIndex > 0 && asset.duration > clipLen + 8 && clips.length <= 3) {
      const availableSlack = asset.duration - clipLen;
      const ratio = Math.min(0.82, (variantIndex * 0.24));
      nextStart = Number((availableSlack * ratio).toFixed(1));
      nextEnd = Number(Math.min(asset.duration, nextStart + clipLen).toFixed(1));
      if (Math.abs(nextStart - clip.startTime) > 0.05 || Math.abs(nextEnd - clip.endTime) > 0.05) {
        windowShifted = true;
      }
    }

    const kenBurns =
      variantIndex % 2 === 1 ? 0.08 : variantIndex % 3 === 0 ? 0.06 : 0;

    return {
      ...clip,
      id: `${clip.id}-b${variantIndex}-${clipIdx}`,
      startTime: nextStart,
      endTime: nextEnd,
      kenBurnsZoom: clip.kenBurnsZoom ?? kenBurns,
      zoom: variantIndex === 0 ? clip.zoom : Number(Math.min(1.25, Math.max(1, clip.zoom)).toFixed(2)),
    };
  });
  return { clips: cloned, windowShifted };
}

/**
 * Generates 3–5 ready-to-export A/B sequence variations from the active project.
 * Rotates viral style presets, hook angles, subtle Ken Burns motion, and (when source
 * video has extra room) alternate highlight cut windows while keeping brief compliance.
 */
export function generateBatchVariations(
  baseProject: SequenceProject,
  assets: MediaAsset[],
  brief: CampaignBrief,
  count = 4
): SequenceProject[] {
  const safeCount = Math.max(2, Math.min(5, Math.round(count)));
  const hookPool = [
    ...(baseProject.hookOptions ?? []),
    ...brief.recommendedHooks,
    ...(baseProject.hookText.trim() ? [baseProject.hookText.trim()] : []),
  ].filter((h, i, arr) => h.trim().length > 0 && arr.indexOf(h) === i);

  const now = Date.now();
  const baseTitle = baseProject.title.replace(/\s*\(Varian [A-E].*\)$/i, '').trim() || 'Klip';

  const results: SequenceProject[] = [];
  for (let i = 0; i < safeCount; i++) {
    const angle = DEFAULT_ANGLE_HOOKS[i % DEFAULT_ANGLE_HOOKS.length];
    const presetId = BATCH_PRESET_CYCLE[i % BATCH_PRESET_CYCLE.length];
    const preset = getViralStylePreset(presetId);
    const patch = presetToProjectPatch(preset);

    const pickedHook = hookPool[i] ?? angle.hookFallback;
    const rawCaption = baseProject.caption || pickedHook;
    const enforcedCaption = enforceBriefCaption(rawCaption, brief);
    const mergedTags = Array.from(
      new Set([...(baseProject.hashtags || []), ...(brief.requiredHashtags || [])].filter(Boolean))
    );
    const { clips: variantClips, windowShifted } = cloneClipsWithWindowShift(
      baseProject.clips,
      assets,
      i
    );

    results.push({
      ...baseProject,
      ...patch,
      id: `batch-${now}-${i + 1}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${baseTitle} (${angle.suffix})`,
      clips: variantClips,
      // When the variant shifts to a different slice of the video, clear stale subtitles & cueSheet
      // so old timestamps never appear over unrelated scenes.
      subtitles: windowShifted ? [] : baseProject.subtitles,
      cueSheet: windowShifted ? undefined : baseProject.cueSheet,
      hookText: pickedHook,
      showHookBanner: true,
      hookDurationSec: Math.min(4.5, Math.max(2.5, baseProject.hookDurationSec || 3.5)),
      aiDirectorNote: `${angle.note} · Gaya ${preset.label}${windowShifted ? ' · Segmen baru (ekstrak ulang subtitle bila perlu)' : ''}`,
      caption: enforcedCaption,
      hashtags: mergedTags,
      createdAt: now + i,
    });
  }

  return results;
}
