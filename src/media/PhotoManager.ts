export interface PhotoItem {
  id: string;
  name: string;
  blob: Blob;
  url: string;
  width: number;
  height: number;
  bytes: number;
  aspect: number;
}

export interface AddPhotosResult {
  added: PhotoItem[];
  errors: string[];
}

const MAX_PHOTO_EDGE = 1600;
const JPEG_QUALITY = 0.86;
const MAX_PHOTOS = 60;
const IMAGE_NAME = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

function makeId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `photo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Fall through to the HTMLImageElement decoder for formats the bitmap
      // decoder rejects (or browsers without imageOrientation support).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
}

/** Downscale and re-encode an image locally (never uploaded). */
export async function compressImageFile(file: File): Promise<CompressedImage> {
  const decoded = await decodeImage(file);
  try {
    const w0 = decoded.width;
    const h0 = decoded.height;
    if (!w0 || !h0) throw new Error('empty image dimensions');
    const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d canvas unavailable');
    ctx.fillStyle = '#0d1020';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, w, h);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('image encoding failed'))),
        'image/jpeg',
        JPEG_QUALITY,
      );
    });
    return { blob, width: w, height: h };
  } finally {
    decoded.release();
  }
}

/**
 * In-memory photo library. Images are re-encoded as JPEG at <=1600px, wrapped
 * in ObjectURLs and never persisted or uploaded anywhere.
 */
export class PhotoManager {
  private _items: PhotoItem[] = [];
  private readonly listeners = new Set<(items: PhotoItem[]) => void>();
  importErrors: string[] = [];

  get items(): PhotoItem[] {
    return this._items;
  }

  get count(): number {
    return this._items.length;
  }

  onChange(listener: (items: PhotoItem[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const snapshot = this._items.slice();
    for (const listener of this.listeners) listener(snapshot);
  }

  async addFiles(files: Iterable<File>): Promise<AddPhotosResult> {
    const added: PhotoItem[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      if (this._items.length + added.length >= MAX_PHOTOS) {
        errors.push(`最多保留 ${MAX_PHOTOS} 张照片，已忽略「${file.name}」`);
        continue;
      }
      const isImage = (file.type && file.type.startsWith('image/')) || IMAGE_NAME.test(file.name);
      if (!isImage) {
        errors.push(`「${file.name}」不是支持的图片格式`);
        continue;
      }
      try {
        const compressed = await compressImageFile(file);
        const url = URL.createObjectURL(compressed.blob);
        const item: PhotoItem = {
          id: makeId(),
          name: file.name,
          blob: compressed.blob,
          url,
          width: compressed.width,
          height: compressed.height,
          bytes: compressed.blob.size,
          aspect: compressed.width / Math.max(1, compressed.height),
        };
        added.push(item);
        this._items.push(item);
      } catch {
        errors.push(`「${file.name}」无法读取（文件可能损坏或格式不受支持）`);
      }
    }
    this.importErrors = errors;
    if (added.length > 0) this.notify();
    return { added, errors };
  }

  remove(id: string): boolean {
    const idx = this._items.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    const [item] = this._items.splice(idx, 1);
    URL.revokeObjectURL(item.url);
    this.notify();
    return true;
  }

  clear(): void {
    if (!this._items.length) return;
    for (const item of this._items) URL.revokeObjectURL(item.url);
    this._items = [];
    this.notify();
  }

  move(from: number, to: number): boolean {
    const n = this._items.length;
    if (from < 0 || from >= n) return false;
    const target = Math.max(0, Math.min(n - 1, to));
    if (target === from) return false;
    const [item] = this._items.splice(from, 1);
    this._items.splice(target, 0, item);
    this.notify();
    return true;
  }

  dispose(): void {
    for (const item of this._items) URL.revokeObjectURL(item.url);
    this._items = [];
    this.listeners.clear();
  }
}
