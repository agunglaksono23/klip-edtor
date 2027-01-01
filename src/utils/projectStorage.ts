import type { CampaignBrief, MediaAsset, SequenceProject } from '../types/clip';

const DB_NAME = 'klipsiap_workspace_v1';
const DB_VERSION = 1;
const STORE_MEDIA = 'media_assets';

const KEY_ACTIVE_PROJECT = 'klipsiap_active_project_v1';
const KEY_ACTIVE_TRANSCRIPT = 'klipsiap_active_transcript_v1';
const KEY_ACTIVE_BRIEF_ID = 'klipsiap_active_brief_id_v1';
const KEY_ACTIVE_BRIEF = 'klipsiap_active_brief_v1';

interface StoredMediaRecord {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  blob: Blob;
  meta: Omit<MediaAsset, 'objectUrl' | 'file'>;
}

function openWorkspaceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MEDIA)) {
          db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveMediaAssetToIdb(asset: MediaAsset): Promise<boolean> {
  const db = await openWorkspaceDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA);
      const { objectUrl: _url, file, ...meta } = asset;
      const record: StoredMediaRecord = {
        id: asset.id,
        name: file.name || asset.name,
        type: file.type || (asset.kind === 'audio' ? 'audio/mpeg' : 'video/mp4'),
        lastModified: file.lastModified || asset.createdAt,
        blob: file,
        meta,
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function saveMediaAssetsToIdb(assets: MediaAsset[]): Promise<void> {
  for (const a of assets) {
    // Avoid failing entire save batch on a single oversized file
    await saveMediaAssetToIdb(a).catch(() => false);
  }
}

export async function deleteMediaAssetFromIdb(id: string): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      tx.objectStore(STORE_MEDIA).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadMediaAssetsFromIdb(): Promise<MediaAsset[]> {
  const db = await openWorkspaceDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA, 'readonly');
      const req = tx.objectStore(STORE_MEDIA).getAll();
      req.onsuccess = () => {
        db.close();
        const rows = Array.isArray(req.result) ? (req.result as StoredMediaRecord[]) : [];
        const restored: MediaAsset[] = [];
        for (const row of rows) {
          if (!row || !row.blob || !row.meta?.id) continue;
          const file = new File([row.blob], row.name || row.meta.name, {
            type: row.type || row.blob.type || 'video/mp4',
            lastModified: row.lastModified || Date.now(),
          });
          restored.push({
            ...row.meta,
            file,
            objectUrl: URL.createObjectURL(file),
          });
        }
        restored.sort((a, b) => a.createdAt - b.createdAt);
        resolve(restored);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export function saveActiveWorkspaceLocal(
  project: SequenceProject,
  transcript: string,
  activeBriefId: string,
  activeBrief?: CampaignBrief
): void {
  try {
    localStorage.setItem(KEY_ACTIVE_PROJECT, JSON.stringify(project));
    localStorage.setItem(KEY_ACTIVE_TRANSCRIPT, transcript);
    localStorage.setItem(KEY_ACTIVE_BRIEF_ID, activeBriefId);
    if (activeBrief) {
      localStorage.setItem(KEY_ACTIVE_BRIEF, JSON.stringify(activeBrief));
    }
  } catch {
    // Ignore quota errors cleanly
  }
}

export function loadActiveWorkspaceLocal(): {
  project: SequenceProject | null;
  transcript: string;
  activeBriefId: string | null;
  activeBrief: CampaignBrief | null;
} {
  try {
    const rawProj = localStorage.getItem(KEY_ACTIVE_PROJECT);
    const transcript = localStorage.getItem(KEY_ACTIVE_TRANSCRIPT) ?? '';
    const activeBriefId = localStorage.getItem(KEY_ACTIVE_BRIEF_ID);
    const rawBrief = localStorage.getItem(KEY_ACTIVE_BRIEF);
    const project = rawProj ? (JSON.parse(rawProj) as SequenceProject) : null;
    const activeBrief = rawBrief ? (JSON.parse(rawBrief) as CampaignBrief) : null;
    return { project, transcript, activeBriefId, activeBrief };
  } catch {
    return { project: null, transcript: '', activeBriefId: null, activeBrief: null };
  }
}

export async function clearMediaAssetsIdb(): Promise<void> {
  const db = await openWorkspaceDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      tx.objectStore(STORE_MEDIA).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
