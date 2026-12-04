// Local music: folder access (File System Access API with a file-input fallback) and tag reading.
import { parseBlob } from 'music-metadata';
import { idbGet, idbSet } from '../lib/idb';

export const AUDIO_EXT = /\.(mp3|m4a|aac|wav|wave|flac|ogg|oga|opus|aif|aiff|webm)$/i;

export interface FoundFile {
  file: File;
  path: string;
}

export const fileKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;

type DirHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
};

declare global {
  interface Window {
    showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
}

export const canPickFolders = () => typeof window.showDirectoryPicker === 'function';

async function scan(dir: FileSystemDirectoryHandle, prefix: string, out: FoundFile[]) {
  for await (const entry of dir.values()) {
    if (entry.kind === 'file') {
      if (AUDIO_EXT.test(entry.name)) {
        const file = await (entry as FileSystemFileHandle).getFile();
        out.push({ file, path: prefix + entry.name });
      }
    } else if (!entry.name.startsWith('.')) {
      await scan(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`, out);
    }
  }
}

const HANDLES = 'folderHandles';

/** Ask for a music folder, remember it for next time, and list its audio files. */
export async function pickFolder(): Promise<FoundFile[] | null> {
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await window.showDirectoryPicker!({ id: 'djsheer-music', mode: 'read' });
  } catch {
    return null; // picker dismissed
  }
  const saved = (await idbGet<FileSystemDirectoryHandle[]>(HANDLES)) ?? [];
  const dupes = await Promise.all(saved.map((h) => h.isSameEntry(handle)));
  if (!dupes.some(Boolean)) await idbSet(HANDLES, [...saved, handle]);
  const out: FoundFile[] = [];
  await scan(handle, `${handle.name}/`, out);
  return out;
}

export async function savedFolders(): Promise<{ name: string; granted: boolean }[]> {
  const saved = ((await idbGet<DirHandle[]>(HANDLES)) ?? []) as DirHandle[];
  return Promise.all(
    saved.map(async (h) => ({ name: h.name, granted: (await h.queryPermission?.({ mode: 'read' })) === 'granted' })),
  );
}

/**
 * Re-open remembered folders. With `ask` (needs a click), the browser may prompt for access again.
 */
export async function reopenFolders(ask: boolean): Promise<FoundFile[]> {
  const saved = ((await idbGet<DirHandle[]>(HANDLES)) ?? []) as DirHandle[];
  const out: FoundFile[] = [];
  for (const h of saved) {
    let perm = await h.queryPermission?.({ mode: 'read' });
    if (perm !== 'granted' && ask) perm = await h.requestPermission?.({ mode: 'read' });
    if (perm === 'granted') await scan(h, `${h.name}/`, out);
  }
  return out;
}

export async function forgetFolders() {
  await idbSet(HANDLES, []);
}

/** Fallback for browsers without folder access: a multi-file input. */
export function pickFiles(directory: boolean): Promise<FoundFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'audio/*,.flac,.aiff,.aif,.opus';
    if (directory) input.setAttribute('webkitdirectory', '');
    input.onchange = () => {
      const files = Array.from(input.files ?? []).filter((f) => AUDIO_EXT.test(f.name));
      resolve(files.map((file) => ({ file, path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name })));
    };
    input.oncancel = () => resolve([]);
    input.click();
  });
}

export interface Tags {
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  isrc?: string;
  art?: string;
}

function fromFilename(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[^.]+$/, '').replace(/^\d{1,3}[\s._-]+/, '').replace(/_/g, ' ');
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { artist: '', title: base.trim() };
}

async function thumbnail(data: Uint8Array, format: string): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(new Blob([data as BlobPart], { type: format }));
    const size = 96;
    const c = new OffscreenCanvas(size, size);
    const g = c.getContext('2d')!;
    const s = Math.min(bmp.width, bmp.height);
    g.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
    bmp.close();
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    return await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}

export async function readTags(file: File): Promise<Tags> {
  const fallback = fromFilename(file.name);
  try {
    const meta = await parseBlob(file, { duration: false, skipCovers: false });
    const c = meta.common;
    const pic = c.picture?.[0];
    return {
      title: c.title?.trim() || fallback.title,
      artist: (c.artists?.join(', ') || c.artist || fallback.artist || '').trim(),
      album: c.album,
      durationMs: meta.format.duration ? meta.format.duration * 1000 : undefined,
      isrc: c.isrcs?.[0],
      art: pic ? await thumbnail(pic.data, pic.format) : undefined,
    };
  } catch {
    return { ...fallback };
  }
}
