import React, { useEffect, useRef, useState } from 'react';
import { Camera, ImageIcon, ImagePlus, Loader2, Trash2, Upload, X } from 'lucide-react';
import { useItemPhoto, usePhotos } from '../context/PhotoContext';
import { ItemPhoto, PhotoOwnerType } from '../types/database';
import { CompressedImage, compressImage, formatBytes } from '../utils/image';

// ---------------------------------------------------------------------------
// Thumbnails & full-size viewer
// ---------------------------------------------------------------------------

export const PhotoLightbox: React.FC<{ src: string; title?: string; onClose: () => void }> = ({ src, title, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="no-print fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/70 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div className="relative max-h-full max-w-lg rounded-xl bg-white p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={onClose}
          className="absolute right-2 top-2 rounded-full bg-white/90 p-1.5 text-slate-600 shadow hover:text-slate-900"
          aria-label="Close photo"
        >
          <X className="h-4 w-4" />
        </button>
        <img src={src} alt={title || 'Item photo'} className="max-h-[75vh] w-auto rounded-lg object-contain" />
        {title && <div className="mt-2 text-center text-sm font-medium text-slate-700">{title}</div>}
      </div>
    </div>
  );
};

interface PhotoThumbProps {
  photo: ItemPhoto | null;
  size?: number;
  title?: string;
  placeholder?: boolean;
  className?: string;
  zoomable?: boolean;
}

export const PhotoThumb: React.FC<PhotoThumbProps> = ({ photo, size = 40, title, placeholder = false, className = '', zoomable = true }) => {
  const [open, setOpen] = useState(false);
  if (!photo) {
    if (!placeholder) return null;
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-slate-300 ${className}`}
        style={{ width: size, height: size }}
        title="No photo"
      >
        <ImageIcon style={{ width: size * 0.42, height: size * 0.42 }} />
      </div>
    );
  }
  const img = (
    <img
      src={photo.data_url}
      alt={title || 'Item photo'}
      width={size}
      height={size}
      loading="lazy"
      className={`shrink-0 rounded-lg border border-slate-200 bg-white object-cover ${className}`}
      style={{ width: size, height: size }}
    />
  );
  if (!zoomable) return img;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        className="shrink-0 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C88A12]/50"
        title="View photo"
      >
        {img}
      </button>
      {open && <PhotoLightbox src={photo.data_url} title={title} onClose={() => setOpen(false)} />}
    </>
  );
};

/** Thumbnail of the photo for a stock unit (falls back to its product's photo). Renders nothing if there is none. */
export const ItemPhotoThumb: React.FC<{
  stockItemId?: string | null;
  productId?: string | null;
  size?: number;
  title?: string;
  placeholder?: boolean;
  className?: string;
  zoomable?: boolean;
}> = ({ stockItemId, productId, ...rest }) => {
  const photo = useItemPhoto(stockItemId, productId);
  return <PhotoThumb photo={photo} {...rest} />;
};

// ---------------------------------------------------------------------------
// Webcam capture (desktop / laptop). On phones the file input's camera is used.
// ---------------------------------------------------------------------------

export const canUseLiveCamera = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

const CameraCaptureModal: React.FC<{ onCapture: (canvas: HTMLCanvasElement) => void; onClose: () => void; onFallback: () => void }> = ({
  onCapture,
  onClose,
  onFallback,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => undefined);
        }
      })
      .catch((err: Error) => {
        setError(
          err?.name === 'NotAllowedError'
            ? 'Camera permission was blocked. Allow the camera in your browser, or choose a photo file instead.'
            : 'No camera was found on this device. Choose a photo file instead.'
        );
      });
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const capture = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    onCapture(canvas);
  };

  return (
    <div className="no-print fixed inset-0 z-[95] flex items-center justify-center bg-slate-900/70 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg rounded-xl bg-white p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-display text-base font-bold text-slate-900">Take item photo</h3>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:text-slate-900" aria-label="Close camera">
            <X className="h-5 w-5" />
          </button>
        </div>
        {error ? (
          <div className="space-y-3">
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">{error}</p>
            <button
              type="button"
              onClick={onFallback}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Upload className="h-4 w-4" /> Choose photo file
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-hidden rounded-lg bg-slate-900">
              <video
                ref={videoRef}
                playsInline
                muted
                onLoadedData={() => setReady(true)}
                className="aspect-[4/3] w-full object-cover"
              />
            </div>
            <p className="mt-2 text-xs text-slate-500">Place the coin / bar in good light against a plain background.</p>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600">
                Cancel
              </button>
              <button
                type="button"
                disabled={!ready}
                onClick={capture}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#C88A12] px-4 py-2 text-sm font-semibold text-white hover:bg-[#AE750B] disabled:opacity-50"
              >
                <Camera className="h-4 w-4" /> Capture
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Picker: upload a file or take a photo; the picture is compressed right away
// ---------------------------------------------------------------------------

interface PhotoPickerProps {
  /** What is shown now: a newly picked picture, else the saved one. */
  previewUrl: string | null;
  previewInfo?: string;
  busy?: boolean;
  onPicked: (img: CompressedImage) => void;
  onRemove?: () => void;
  removeLabel?: string;
  size?: number;
}

export const PhotoPicker: React.FC<PhotoPickerProps> = ({
  previewUrl,
  previewInfo,
  busy = false,
  onPicked,
  onRemove,
  removeLabel = 'Remove',
  size = 96,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const handleSource = async (source: Blob | HTMLCanvasElement) => {
    setError('');
    setWorking(true);
    try {
      onPicked(await compressImage(source));
    } catch (err) {
      setError((err as Error).message || 'Could not read this photo.');
    } finally {
      setWorking(false);
    }
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) handleSource(f);
  };

  const takePhoto = () => {
    // Phones/tablets: the native camera via the file input is the best experience.
    const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    if (!isTouch && canUseLiveCamera()) setCameraOpen(true);
    else captureRef.current?.click();
  };

  const isBusy = busy || working;

  return (
    <div className="flex items-start gap-3">
      <div
        className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
        style={{ width: size, height: size }}
      >
        {previewUrl ? (
          <img src={previewUrl} alt="Item photo preview" className="h-full w-full object-cover" />
        ) : (
          <ImagePlus className="h-7 w-7 text-slate-300" />
        )}
        {isBusy && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/70">
            <Loader2 className="h-5 w-5 animate-spin text-[#C88A12]" />
          </div>
        )}
      </div>
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" /> Upload
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={takePhoto}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Camera className="h-3.5 w-3.5" /> Take photo
          </button>
          {previewUrl && onRemove && (
            <button
              type="button"
              disabled={isBusy}
              onClick={onRemove}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> {removeLabel}
            </button>
          )}
        </div>
        <p className="text-[11px] leading-snug text-slate-500">
          {previewInfo || 'Optional. Photos are resized and compressed automatically before saving.'}
        </p>
        {error && <p className="text-xs font-medium text-rose-700">{error}</p>}
      </div>
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFile} />
      <input ref={captureRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} />
      {cameraOpen && (
        <CameraCaptureModal
          onClose={() => setCameraOpen(false)}
          onFallback={() => {
            setCameraOpen(false);
            fileRef.current?.click();
          }}
          onCapture={(canvas) => {
            setCameraOpen(false);
            handleSource(canvas);
          }}
        />
      )}
    </div>
  );
};

export function describeCompressed(img: { width: number; height: number; bytes?: number; size_bytes?: number; mimeType?: string; mime_type?: string }): string {
  const bytes = img.bytes ?? img.size_bytes ?? 0;
  const fmt = (img.mimeType || img.mime_type || '').replace('image/', '').toUpperCase();
  return `${img.width}×${img.height} ${fmt} · ${formatBytes(bytes)}`;
}

// ---------------------------------------------------------------------------
// Manage the saved photo of one item straight away (stock unit or product)
// ---------------------------------------------------------------------------

export const PhotoManagerModal: React.FC<{
  ownerType: PhotoOwnerType;
  ownerId: string;
  title: string;
  subtitle?: string;
  fallbackNote?: string;
  onClose: () => void;
}> = ({ ownerType, ownerId, title, subtitle, fallbackNote, onClose }) => {
  const { saveCompressed, removePhoto } = usePhotos();
  const saved = useItemPhoto(ownerType === 'stock_item' ? ownerId : null, ownerType === 'product' ? ownerId : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await fn();
      setNote(done);
    } catch (err) {
      setError((err as Error).message || 'Could not save the photo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="no-print fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-display text-base font-bold text-slate-900">{title}</h3>
            {subtitle && <p className="mt-0.5 truncate text-xs text-slate-500">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:text-slate-900" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        <PhotoPicker
          size={128}
          busy={busy}
          previewUrl={saved?.data_url || null}
          previewInfo={saved ? `Saved photo · ${describeCompressed(saved)}` : undefined}
          onPicked={(img) => run(() => saveCompressed(ownerType, ownerId, img), `Photo saved (${describeCompressed(img)}).`)}
          onRemove={() => run(() => removePhoto(ownerType, ownerId), 'Photo removed.')}
        />
        {fallbackNote && !saved && <p className="mt-3 text-xs text-slate-500">{fallbackNote}</p>}
        {note && <p className="mt-3 text-xs font-medium text-emerald-700">{note}</p>}
        {error && <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className="rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-semibold text-white">
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
