import type { CampaignBrief, SequenceProject } from '../types/clip';
import { composeFullCaption, getSequenceDuration } from './briefEngine';

export function buildCaptionPackText(
  project: SequenceProject,
  brief?: CampaignBrief
): string {
  const fullCaption = composeFullCaption(project.caption, project.hashtags);
  const dur = getSequenceDuration(project.clips).toFixed(1);
  const lines: Array<string | null> = [
    `=== ${project.title} ===`,
    `Rasio: ${project.aspectRatio} | Durasi: ${dur} dtk | Klip: ${project.clips.length}`,
    brief ? `Brief: ${brief.title} (${brief.version})` : null,
    project.hookText ? `Hook: ${project.hookText}` : null,
    project.ctaBannerText ? `CTA: ${project.ctaBannerText}` : null,
    '',
    '--- CAPTION SIAP POSTING ---',
    fullCaption || '(Caption belum diisi)',
    '',
    '--- HASHTAG ---',
    project.hashtags.join(' ') || '(Tidak ada hashtag)',
    '',
    '--- PLATFORM ---',
    brief?.allowedPlatforms?.join(', ') || 'TikTok, Instagram Reels, YouTube Shorts',
  ];

  return lines.filter((l): l is string => l !== null).join('\n');
}

export function buildBatchCaptionPackText(
  projects: SequenceProject[],
  allBriefs: CampaignBrief[]
): string {
  if (projects.length === 0) return 'Antrean kosong.';
  const briefMap = new Map(allBriefs.map((b) => [b.id, b]));
  return projects
    .map((p, idx) => {
      const b = briefMap.get(p.briefId);
      return `[#${idx + 1}]\n${buildCaptionPackText(p, b)}`;
    })
    .join('\n\n========================================\n\n');
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function slugifyFilename(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'klipsiap'
  );
}
