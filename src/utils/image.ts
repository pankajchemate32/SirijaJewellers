/**
 * Image helpers for item photos: shrink a camera/phone photo to a small,
 * good-looking WebP (JPEG where WebP encoding is not supported) before it is
 * saved, and turn a saved photo into a small JPEG for PDF invoices.
 */

export interface CompressedImage {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
}

/** Longest side of a saved photo, in pixels. Plenty for the billing screen and a printed bill. */
export const PHOTO_MAX_DIMENSION = 640;
/** Aim to keep each saved photo under this size. */
export const PHOTO_TARGET_BYTES = 60 * 1024;
/** Refuse absurd source files before decoding them. */
const MAX_SOURCE_BYTES = 30 * 1024 * 1024;
const MIN_DIMENSION = 280;

export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This file could not be read as a picture. Please use a JPG, PNG or WebP photo.'));
    img.src = src;
  });
}

/** Draws the source onto a white canvas of the given size, halving in steps for a sharper downscale. */
function drawScaled(source: CanvasImageSource, srcW: number, srcH: number, w: number, h: number): HTMLCanvasElement {
  let current: CanvasImageSource = source;
  let cw = srcW;
  let ch = srcH;
  // Step down by halves first (much better quality than one big jump).
  while (cw / 2 > w && ch / 2 > h) {
    const step = document.createElement('canvas');
    step.width = Math.round(cw / 2);
    step.height = Math.round(ch / 2);
    const sctx = step.getContext('2d')!;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(current, 0, 0, step.width, step.height);
    current = step;
    cw = step.width;
    ch = step.height;
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff'; // transparent PNGs get a clean white background
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(current, 0, 0, w, h);
  return canvas;
}

let webpSupport: boolean | null = null;
function canEncodeWebp(): boolean {
  if (webpSupport === null) {
    const c = document.createElement('canvas');
    c.width = c.height = 2;
    webpSupport = c.toDataURL('image/webp').startsWith('data:image/webp');
  }
  return webpSupport;
}

/**
 * Compresses a picture (file from upload/camera, or a canvas from the webcam):
 * resizes so the longest side is at most PHOTO_MAX_DIMENSION, then lowers
 * quality (and if needed size) until it fits PHOTO_TARGET_BYTES.
 * The phone's EXIF rotation is applied by the browser when decoding.
 */
export async function compressImage(
  source: Blob | HTMLCanvasElement,
  maxDimension = PHOTO_MAX_DIMENSION,
  targetBytes = PHOTO_TARGET_BYTES
): Promise<CompressedImage> {
  let el: CanvasImageSource;
  let srcW: number;
  let srcH: number;
  let objectUrl: string | null = null;
  if (source instanceof HTMLCanvasElement) {
    el = source;
    srcW = source.width;
    srcH = source.height;
  } else {
    if (source.type && !source.type.startsWith('image/')) {
      throw new Error('Please choose a picture file (JPG, PNG or WebP).');
    }
    if (source.size > MAX_SOURCE_BYTES) {
      throw new Error('This picture is larger than 30 MB. Please choose a smaller photo.');
    }
    objectUrl = URL.createObjectURL(source);
    const img = await loadImageElement(objectUrl);
    el = img;
    srcW = img.naturalWidth;
    srcH = img.naturalHeight;
  }
  try {
    if (!srcW || !srcH) throw new Error('This picture appears to be empty.');
    const mimeType = canEncodeWebp() ? 'image/webp' : 'image/jpeg';
    const qualities = [0.8, 0.72, 0.64, 0.56, 0.48];
    let dim = maxDimension;
    let best: CompressedImage | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const scale = Math.min(1, dim / Math.max(srcW, srcH));
      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));
      const canvas = drawScaled(el, srcW, srcH, w, h);
      for (const q of qualities) {
        const dataUrl = canvas.toDataURL(mimeType, q);
        const bytes = dataUrlBytes(dataUrl);
        if (!best || bytes < best.bytes) best = { dataUrl, mimeType, width: w, height: h, bytes };
        if (bytes <= targetBytes) return { dataUrl, mimeType, width: w, height: h, bytes };
      }
      if (dim <= MIN_DIMENSION) break;
      dim = Math.max(MIN_DIMENSION, Math.round(dim * 0.8));
    }
    return best!;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

export interface PdfImage {
  dataUrl: string; // JPEG, which every PDF reader and jsPDF support natively
  width: number;
  height: number;
}

/** Converts a saved photo to a small JPEG for embedding in a PDF (keeps the PDF light). */
export async function toPdfImage(dataUrl: string, maxDimension = 260): Promise<PdfImage> {
  const img = await loadImageElement(dataUrl);
  const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = drawScaled(img, img.naturalWidth, img.naturalHeight, w, h);
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), width: w, height: h };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
}
