import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BriefLibraryView } from './components/BriefLibraryView';
import { ExportModal } from './components/ExportModal';
import { GuideView } from './components/GuideView';
import { InspectorPanel } from './components/InspectorPanel';
import { MediaBinPanel } from './components/MediaBinPanel';
import { PreviewStage } from './components/PreviewStage';
import { QueueView } from './components/QueueView';
import { TopBar } from './components/TopBar';
import { CLIPPING_MODE_META, INITIAL_BRIEFS } from './data/seedData';
import type {
  AppView,
  AssetCategory,
  CampaignBrief,
  MediaAsset,
  SequenceProject,
  TimelineClip,
} from './types/clip';
import {
  analyzeMaterialReadiness,
  autoBuildSequenceFromBrief,
  inferAssetCategory,
  resolveClipAtSequenceTime,
} from './utils/briefEngine';
import {
  captureVideoThumbnail,
  fastProbeMedia,
  isPlayheadInsideClip,
} from './utils/mediaUtils';

const STORAGE_BRIEFS_KEY = 'klipsiap_custom_briefs_v3';
const STORAGE_QUEUE_KEY = 'klipsiap_sequence_queue_v3';

function createInitialProject(brief: CampaignBrief): SequenceProject {
  return {
    id: `proj-${Date.now()}`,
    title: 'Klip Baru',
    briefId: brief.id,
    aspectRatio: brief.aspectRatio,
    clips: [],
    bgmAssetId: null,
    bgmVolume: 0.25,
    bgmStartOffset: 0,
    subtitles: [],
    captionStyle: brief.defaultCaptionStyle,
    subtitlePositionY: 0.76,
    hookText: '',
    hookStyle: 'glass',
    showHookBanner: false,
    hookDurationSec: 3.5,
    persistentLabel: brief.optionalScreenLabel,
    showPersistentLabel: Boolean(brief.optionalScreenLabel),
    ctaBannerText: brief.requiredCta,
    showCtaEndCard: false,
    ctaEndDurationSec: 3,
    suppressOverlaysOnBumper: true,
    watermarkText: '',
    caption: brief.requiredCta || '',
    hashtags: [...brief.requiredHashtags],
    selectedNarrative: brief.narratives[0] ?? '',
    createdAt: Date.now(),
  };
}

function normalizeLoadedProject(raw: SequenceProject): SequenceProject {
  return {
    ...raw,
    subtitlePositionY: typeof raw.subtitlePositionY === 'number' ? raw.subtitlePositionY : 0.76,
    hookStyle: raw.hookStyle ?? 'glass',
    suppressOverlaysOnBumper: raw.suppressOverlaysOnBumper ?? true,
  };
}

function loadSavedBriefs(): CampaignBrief[] {
  try {
    const raw = localStorage.getItem(STORAGE_BRIEFS_KEY);
    if (!raw) return INITIAL_BRIEFS;
    const custom = JSON.parse(raw) as CampaignBrief[];
    if (!Array.isArray(custom)) return INITIAL_BRIEFS;
    return [...INITIAL_BRIEFS, ...custom.filter((b) => b.isCustom)];
  } catch {
    return INITIAL_BRIEFS;
  }
}

function loadSavedQueue(): SequenceProject[] {
  try {
    const raw = localStorage.getItem(STORAGE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SequenceProject[];
    return Array.isArray(parsed) ? parsed.map(normalizeLoadedProject) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('studio');
  const [briefs, setBriefs] = useState<CampaignBrief[]>(loadSavedBriefs);
  // Default to Universal Free Mode (never hardcoded to a single brand campaign!)
  const [activeBrief, setActiveBrief] = useState<CampaignBrief>(INITIAL_BRIEFS[0]);
  const [queue, setQueue] = useState<SequenceProject[]>(loadSavedQueue);

  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [project, setProject] = useState<SequenceProject>(() =>
    createInitialProject(INITIAL_BRIEFS[0])
  );
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const playheadRefValue = useRef(0);
  const playbackBusyRef = useRef(false);
  const thumbQueueRunning = useRef(false);
  const pendingThumbs = useRef<Array<{ id: string; url: string; duration: number }>>([]);
  const uploadSectionRef = useRef<HTMLDivElement | null>(null);

  const [transcript, setTranscript] = useState<string>('');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analyzeStatus, setAnalyzeStatus] = useState<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [autoEditNotice, setAutoEditNotice] = useState<string | null>(null);

  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const quickUploadRef = useRef<HTMLInputElement>(null);
  const assetsRef = useRef<MediaAsset[]>([]);
  assetsRef.current = assets;

  const readiness = useMemo(
    () => analyzeMaterialReadiness(activeBrief, assets),
    [activeBrief, assets]
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_BRIEFS_KEY, JSON.stringify(briefs.filter((b) => b.isCustom)));
    } catch {
      // Ignore quota errors
    }
  }, [briefs]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_QUEUE_KEY, JSON.stringify(queue));
    } catch {
      // Ignore quota errors
    }
  }, [queue]);

  useEffect(() => {
    return () => {
      assetsRef.current.forEach((a) => URL.revokeObjectURL(a.objectUrl));
    };
  }, []);

  // Process thumbnails strictly one-by-one ONLY when user is NOT playing/scrubbing (zero decoder contention!)
  const drainThumbnailQueue = useCallback(async () => {
    if (thumbQueueRunning.current) return;
    thumbQueueRunning.current = true;
    try {
      while (pendingThumbs.current.length > 0) {
        if (playbackBusyRef.current) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        const job = pendingThumbs.current.shift();
        if (!job) break;
        const thumb = await captureVideoThumbnail(job.url, job.duration);
        if (thumb) {
          setAssets((prev) =>
            prev.map((a) => (a.id === job.id ? { ...a, thumbnailUrl: thumb } : a))
          );
        }
        await new Promise((r) => setTimeout(r, 120));
      }
    } finally {
      thumbQueueRunning.current = false;
    }
  }, []);

  const handleUploadFiles = useCallback(
    async (files: FileList | File[], defaultCategory?: AssetCategory) => {
      const fileArray = Array.from(files);
      if (fileArray.length === 0) return;

      // Probe metadata in parallel (fast, zero seek for MP4!)
      const newAssets: MediaAsset[] = await Promise.all(
        fileArray.map(async (file) => {
          const isAudio =
            file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac)$/i.test(file.name);
          const kind: 'video' | 'audio' = isAudio ? 'audio' : 'video';
          const objectUrl = URL.createObjectURL(file);
          const meta = await fastProbeMedia(objectUrl, kind);
          const category = defaultCategory ?? inferAssetCategory(file.name, kind);
          return {
            id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            category,
            kind,
            objectUrl,
            file,
            duration: meta.duration,
            sizeBytes: file.size,
            width: meta.width,
            height: meta.height,
            createdAt: Date.now(),
          };
        })
      );

      setAssets((prev) => [...prev, ...newAssets]);

      // Queue background thumbnail extraction without blocking UI or upload!
      for (const asset of newAssets) {
        if (asset.kind === 'video') {
          pendingThumbs.current.push({
            id: asset.id,
            url: asset.objectUrl,
            duration: asset.duration,
          });
        }
      }
      setTimeout(() => {
        drainThumbnailQueue();
      }, 250);

      const firstAudio = newAssets.find((a) => a.kind === 'audio');
      if (firstAudio) {
        setProject((p) => (p.bgmAssetId ? p : { ...p, bgmAssetId: firstAudio.id }));
      }

      const newVideos = newAssets.filter((a) => a.kind === 'video');
      if (newVideos.length > 0) {
        setProject((prev) => {
          if (prev.clips.length > 0 && !defaultCategory) return prev;
          const addedClips: TimelineClip[] = newVideos.map((v) => ({
            id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            assetId: v.id,
            title: v.name.replace(/\.[^/.]+$/, '').slice(0, 42),
            category: v.category,
            startTime: 0,
            endTime: Number(v.duration.toFixed(1)),
            fitMode: v.width && v.height && v.width > v.height ? 'fit-blur' : 'fill',
            focusX: 0.5,
            focusY: 0.4,
            zoom: 1,
            speed: 1,
            volume: 1,
          }));
          const merged = [...prev.clips, ...addedClips];
          merged.sort((a, b) => {
            if (a.category === 'bumper' && b.category !== 'bumper') return 1;
            if (a.category !== 'bumper' && b.category === 'bumper') return -1;
            return 0;
          });
          return {
            ...prev,
            title: prev.clips.length === 0 ? addedClips[0].title : prev.title,
            clips: merged,
          };
        });
      }
    },
    [drainThumbnailQueue]
  );

  const handleUpdateAssetCategory = useCallback((assetId: string, category: AssetCategory) => {
    setAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, category } : a)));
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.map((c) => (c.assetId === assetId ? { ...c, category } : c)),
    }));
  }, []);

  const handleRemoveAsset = useCallback((assetId: string) => {
    setAssets((prev) => {
      const target = prev.find((a) => a.id === assetId);
      if (target) URL.revokeObjectURL(target.objectUrl);
      return prev.filter((a) => a.id !== assetId);
    });
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.filter((c) => c.assetId !== assetId),
      bgmAssetId: prev.bgmAssetId === assetId ? null : prev.bgmAssetId,
    }));
  }, []);

  const handleAddAssetToTimeline = useCallback((asset: MediaAsset) => {
    const clip: TimelineClip = {
      id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      assetId: asset.id,
      title: asset.name.replace(/\.[^/.]+$/, '').slice(0, 42),
      category: asset.category,
      startTime: 0,
      endTime: Number(asset.duration.toFixed(1)),
      fitMode: asset.width && asset.height && asset.width > asset.height ? 'fit-blur' : 'fill',
      focusX: 0.5,
      focusY: 0.4,
      zoom: 1,
      speed: 1,
      volume: 1,
    };
    setProject((prev) => {
      const next = [...prev.clips, clip];
      if (clip.category !== 'bumper') {
        const lastIdx = next.findIndex((c) => c.category === 'bumper');
        if (lastIdx >= 0 && lastIdx < next.length - 1) {
          next.pop();
          next.splice(lastIdx, 0, clip);
        }
      }
      return { ...prev, clips: next };
    });
    setSelectedClipId(clip.id);
  }, []);

  const handleUpdateClip = useCallback((clipId: string, patch: Partial<TimelineClip>) => {
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
    }));
  }, []);

  const handleSplitClipAtTime = useCallback((seqTime: number) => {
    setProject((prev) => {
      const res = resolveClipAtSequenceTime(prev.clips, seqTime);
      if (!res || !isPlayheadInsideClip(seqTime, res.slot.seqStart, res.slot.seqEnd, 0.5)) {
        return prev;
      }
      const orig = res.slot.clip;
      const splitPoint = Number(res.sourceTime.toFixed(2));
      const first: TimelineClip = { ...orig, endTime: splitPoint };
      const second: TimelineClip = {
        ...orig,
        id: `tclip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        startTime: splitPoint,
        title: `${orig.title} (2)`.slice(0, 42),
      };
      const copy = [...prev.clips];
      copy.splice(res.index, 1, first, second);
      setSelectedClipId(second.id);
      return { ...prev, clips: copy };
    });
  }, []);

  const handleMoveClip = useCallback((clipId: string, dir: -1 | 1) => {
    setProject((prev) => {
      const idx = prev.clips.findIndex((c) => c.id === clipId);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= prev.clips.length) return prev;
      const copy = [...prev.clips];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return { ...prev, clips: copy };
    });
  }, []);

  const handleRemoveClip = useCallback((clipId: string) => {
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.filter((c) => c.id !== clipId),
    }));
    setSelectedClipId((cur) => (cur === clipId ? null : cur));
  }, []);

  const handleUpdateProject = useCallback((patch: Partial<SequenceProject>) => {
    setProject((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSelectBgm = useCallback((id: string | null) => {
    setProject((p) => ({ ...p, bgmAssetId: id }));
  }, []);

  const applyBriefToProject = useCallback((brief: CampaignBrief) => {
    setActiveBrief(brief);
    setProject((prev) => ({
      ...prev,
      briefId: brief.id,
      aspectRatio: brief.aspectRatio,
      captionStyle: brief.defaultCaptionStyle,
      persistentLabel: brief.optionalScreenLabel,
      showPersistentLabel: Boolean(brief.optionalScreenLabel),
      ctaBannerText: brief.requiredCta,
      hashtags: brief.requiredHashtags.length > 0 ? [...brief.requiredHashtags] : prev.hashtags,
    }));
  }, []);

  const handleSelectBriefTemplate = useCallback(
    (id: string) => {
      const found = briefs.find((b) => b.id === id);
      if (found) applyBriefToProject(found);
    },
    [briefs, applyBriefToProject]
  );

  const handleUpdateBrief = useCallback((patch: Partial<CampaignBrief>) => {
    setAutoEditNotice(null);
    setActiveBrief((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleRunAutoEdit = useCallback(() => {
    if (!readiness.canAutoEdit) return;
    const built = autoBuildSequenceFromBrief(activeBrief, assets, project);
    setProject((prev) => ({
      ...prev,
      title: built.clips[0]?.title || prev.title,
      clips: built.clips,
      bgmAssetId: built.bgmAssetId ?? prev.bgmAssetId,
      aspectRatio: built.aspectRatio,
      captionStyle: built.captionStyle,
      persistentLabel: built.persistentLabel,
      showPersistentLabel: built.showPersistentLabel,
      ctaBannerText: built.ctaBannerText,
      showCtaEndCard: built.showCtaEndCard,
      hashtags: built.hashtags,
      caption: built.caption,
      hookText: built.hookText,
      showHookBanner: built.showHookBanner,
      suppressOverlaysOnBumper: built.suppressOverlaysOnBumper,
    }));
    if (built.clips[0]) setSelectedClipId(built.clips[0].id);
    setAutoEditNotice(
      built.trimmedForMaxDuration
        ? `Timeline disusun (${built.clips.length} klip) & dipangkas otomatis ke batas durasi brief.`
        : `Timeline disusun otomatis (${built.clips.length} klip) sesuai aturan brief!`
    );
  }, [readiness.canAutoEdit, activeBrief, assets, project]);

  const handleJumpToMissing = useCallback(() => {
    uploadSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const handlePlaybackActivityChange = useCallback(
    (busy: boolean) => {
      playbackBusyRef.current = busy;
      if (!busy && pendingThumbs.current.length > 0) {
        drainThumbnailQueue();
      }
    },
    [drainThumbnailQueue]
  );

  const callAiParseBrief = useCallback(async (rawBrief: string) => {
    const response = await fetch('/api/parse-brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawBrief }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || 'Gagal mengurai brief.');
    return data as Partial<CampaignBrief> & { latencyMs?: number };
  }, []);

  const handleAiParseIntoActiveBrief = useCallback(
    async (rawBrief: string) => {
      const parsed = await callAiParseBrief(rawBrief);
      handleUpdateBrief(parsed);
      return { latencyMs: parsed.latencyMs };
    },
    [callAiParseBrief, handleUpdateBrief]
  );

  const handleRunAiAnalysis = useCallback(async () => {
    setAnalyzeError(null);
    setAnalyzeStatus(null);
    setIsAnalyzing(true);
    try {
      const hasRealTranscript = transcript.trim().length >= 12;
      const clipSummary = project.clips
        .map((c, idx) => `${idx + 1}. [${c.category}] ${c.title} (${(c.endTime - c.startTime).toFixed(1)}s)`)
        .join('\n');
      const composedTranscript = hasRealTranscript
        ? transcript.trim()
        : clipSummary
          ? `Catatan susunan klip (TANPA transkrip dialog — jangan buat subtitle):\n${clipSummary}`
          : '';

      if (composedTranscript.length < 10) {
        throw new Error('Tambahkan klip ke timeline atau tempel transkrip terlebih dahulu.');
      }

      const response = await fetch('/api/analyze-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brief: activeBrief,
          transcript: composedTranscript,
          durationSeconds: Math.max(
            activeBrief.minDuration,
            project.clips.reduce((a, c) => a + (c.endTime - c.startTime), 0) || 30
          ),
          niche: activeBrief.mode,
          sourceTitle: project.title,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'Analisis gagal diproses.');
      }

      const firstClip = Array.isArray(data.clips) ? data.clips[0] : null;
      if (firstClip) {
        setProject((prev) => ({
          ...prev,
          hookText: String(firstClip.hookText || prev.hookText),
          showHookBanner: true,
          caption: String(firstClip.caption || prev.caption),
          hashtags:
            Array.isArray(firstClip.hashtags) && firstClip.hashtags.length > 0
              ? firstClip.hashtags.map((h: unknown) => String(h))
              : prev.hashtags,
          subtitles:
            hasRealTranscript && Array.isArray(firstClip.subtitles) && firstClip.subtitles.length > 0
              ? firstClip.subtitles.map((s: Record<string, unknown>, i: number) => ({
                  id: `sub-ai-${Date.now()}-${i}`,
                  start: Math.max(0, Number(s.start) || i * 3),
                  end: Math.max(1, Number(s.end) || (i + 1) * 3),
                  text: String(s.text || ''),
                  highlightWord: s.highlightWord ? String(s.highlightWord) : undefined,
                }))
              : prev.subtitles,
        }));
        const lat = typeof data.latencyMs === 'number' ? ` (${(data.latencyMs / 1000).toFixed(1)} dtk)` : '';
        setAnalyzeStatus(
          hasRealTranscript
            ? `Selesai${lat}: hook, caption & subtitle siap.`
            : `Selesai${lat}: hook & caption siap (tanpa subtitle palsu).`
        );
      }
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Gagal menganalisis.');
      setAnalyzeStatus(null);
    } finally {
      setIsAnalyzing(false);
    }
  }, [transcript, project.clips, project.title, activeBrief]);

  const handleRewriteHookAi = useCallback(async () => {
    const response = await fetch('/api/rewrite-hook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentHook: project.hookText,
        clipTitle: project.title,
        briefObjective: activeBrief.objective || activeBrief.rawBrief,
        mode: activeBrief.mode,
        platform: activeBrief.allowedPlatforms.join(', '),
        requiredHashtags: activeBrief.requiredHashtags,
        requiredCta: activeBrief.requiredCta,
        bannedWords: activeBrief.bannedWords,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || 'Gagal membuat variasi hook.');
    return data as {
      hooks: string[];
      caption: string;
      suggestedHashtags?: string[];
      latencyMs?: number;
    };
  }, [project.hookText, project.title, activeBrief]);

  const handleSaveToQueue = useCallback(() => {
    setQueue((prev) => {
      const exists = prev.some((q) => q.id === project.id);
      return exists ? prev.map((q) => (q.id === project.id ? project : q)) : [project, ...prev];
    });
  }, [project]);

  const getCurrentPlayhead = useCallback(() => playheadRefValue.current, []);

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0C0E] text-[#F4F5F7] lg:h-screen lg:overflow-hidden">
      <input
        ref={quickUploadRef}
        type="file"
        multiple
        accept="video/*,audio/*,.mp4,.webm,.mov,.mkv,.mp3,.wav,.m4a"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleUploadFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onOpenExport={() => setExportOpen(true)}
        queueCount={queue.length}
        hasActiveClip={project.clips.length > 0}
      />

      {activeView === 'studio' && (
        <div className="grid flex-1 grid-cols-1 lg:min-h-0 lg:grid-cols-[276px_minmax(0,1fr)_288px] xl:grid-cols-[288px_minmax(0,1fr)_300px]">
          <div className="order-2 lg:order-1 lg:min-h-0 lg:overflow-hidden">
            <MediaBinPanel
              assets={assets}
              bgmAssetId={project.bgmAssetId}
              brief={activeBrief}
              allBriefs={briefs}
              readiness={readiness}
              autoEditNotice={autoEditNotice}
              uploadSectionRef={uploadSectionRef}
              onUploadFiles={handleUploadFiles}
              onUpdateAssetCategory={handleUpdateAssetCategory}
              onRemoveAsset={handleRemoveAsset}
              onAddAssetToTimeline={handleAddAssetToTimeline}
              onSelectBgm={handleSelectBgm}
              onSelectBriefTemplate={handleSelectBriefTemplate}
              onUpdateBrief={handleUpdateBrief}
              onAiParseBrief={handleAiParseIntoActiveBrief}
              onRunAutoEdit={handleRunAutoEdit}
            />
          </div>

          <div className="order-1 flex min-w-0 flex-col lg:order-2 lg:min-h-0">
            <PreviewStage
              project={project}
              assets={assets}
              activeModeLabel={CLIPPING_MODE_META[activeBrief.mode].shortLabel}
              readiness={readiness}
              selectedClipId={selectedClipId}
              maxHookPercent={activeBrief.maxHookPercent}
              onSelectClip={setSelectedClipId}
              onUpdateClip={handleUpdateClip}
              onSplitClipAtTime={handleSplitClipAtTime}
              onMoveClip={handleMoveClip}
              onRemoveClip={handleRemoveClip}
              onUpdateProject={handleUpdateProject}
              onTriggerUpload={() => quickUploadRef.current?.click()}
              onJumpToMissing={handleJumpToMissing}
              onPlayheadChange={(t) => {
                playheadRefValue.current = t;
              }}
              onPlaybackActivityChange={handlePlaybackActivityChange}
            />
          </div>

          <div className="order-3 lg:min-h-0 lg:overflow-hidden">
            <InspectorPanel
              project={project}
              brief={activeBrief}
              transcript={transcript}
              isAnalyzing={isAnalyzing}
              analyzeStatus={analyzeStatus}
              analyzeError={analyzeError}
              getCurrentPlayhead={getCurrentPlayhead}
              onChangeTranscript={setTranscript}
              onRunAiAnalysis={handleRunAiAnalysis}
              onUpdateProject={handleUpdateProject}
              onSaveToQueue={handleSaveToQueue}
              onRewriteHookAi={handleRewriteHookAi}
            />
          </div>
        </div>
      )}

      {activeView === 'briefs' && (
        <div className="flex-1 overflow-y-auto">
          <BriefLibraryView
            briefs={briefs}
            activeBriefId={activeBrief.id}
            onUseBrief={(b) => {
              applyBriefToProject(b);
              setActiveView('studio');
            }}
            onCreateBrief={(b) => {
              setBriefs((prev) => [b, ...prev]);
              applyBriefToProject(b);
            }}
            onDeleteBrief={(id) => {
              setBriefs((prev) => prev.filter((b) => b.id !== id));
              if (activeBrief.id === id) applyBriefToProject(INITIAL_BRIEFS[0]);
            }}
            onAiParseRawBrief={callAiParseBrief}
          />
        </div>
      )}

      {activeView === 'queue' && (
        <div className="flex-1 overflow-y-auto">
          <QueueView
            queue={queue}
            brief={activeBrief}
            onOpenInStudio={(proj) => {
              setProject(normalizeLoadedProject(proj));
              setActiveView('studio');
            }}
            onRemoveFromQueue={(id) => setQueue((prev) => prev.filter((q) => q.id !== id))}
            onGoToStudio={() => setActiveView('studio')}
          />
        </div>
      )}

      {activeView === 'guide' && (
        <div className="flex-1 overflow-y-auto">
          <GuideView />
        </div>
      )}

      <ExportModal
        open={exportOpen}
        project={project}
        assets={assets}
        brief={activeBrief}
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}
