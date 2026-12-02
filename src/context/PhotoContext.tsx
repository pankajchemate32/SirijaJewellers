import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { announcePhotosChanged, isValidBackupPhoto, photoBackend, photoKey, PHOTOS_CHANGED_EVENT } from '../lib/photos';
import { ItemPhoto, PhotoOwnerType } from '../types/database';
import { CompressedImage, compressImage } from '../utils/image';
import { useStore } from './StoreContext';

/**
 * Photos are looked up through a small index (which items have a photo, and
 * when it last changed) so screens never ask the database for a photo that
 * does not exist. Photos themselves are fetched on demand, batched, and kept
 * in a memory cache.
 */

interface PhotoContextValue {
  /** id -> updated_at for every saved photo. */
  index: Map<string, string>;
  indexReady: boolean;
  hasPhoto: (ownerType: PhotoOwnerType, ownerId: string | null | undefined) => boolean;
  /** Key of the photo to show for a stock unit: its own photo, else its product's photo, else null. */
  resolveKey: (stockItemId: string | null | undefined, productId: string | null | undefined) => string | null;
  getPhotos: (keys: string[]) => Promise<Map<string, ItemPhoto>>;
  peek: (key: string) => ItemPhoto | undefined;
  /** Compresses then saves. */
  savePhoto: (ownerType: PhotoOwnerType, ownerId: string, source: Blob | HTMLCanvasElement) => Promise<ItemPhoto>;
  /** Saves a picture that was already compressed with compressImage(). */
  saveCompressed: (ownerType: PhotoOwnerType, ownerId: string, img: CompressedImage) => Promise<ItemPhoto>;
  removePhoto: (ownerType: PhotoOwnerType, ownerId: string) => Promise<void>;
  exportAllPhotos: () => Promise<ItemPhoto[]>;
  restorePhotos: (photos: unknown) => Promise<number>;
  refreshIndex: () => Promise<void>;
}

const PhotoContext = createContext<PhotoContextValue | null>(null);

const CACHE_LIMIT = 300;

export const PhotoProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, cloudStatus, isCloudMode } = useStore();
  const [index, setIndex] = useState<Map<string, string>>(new Map());
  const [indexReady, setIndexReady] = useState(false);
  const indexRef = useRef(index);
  const cacheRef = useRef<Map<string, ItemPhoto>>(new Map());
  const inflightRef = useRef<Map<string, Promise<ItemPhoto | null>>>(new Map());
  const batchRef = useRef<{ keys: Set<string>; waiters: ((m: Map<string, ItemPhoto>) => void)[]; fail: ((e: unknown) => void)[] } | null>(null);
  const [, setVersion] = useState(0);

  const applyIndex = (next: Map<string, string>) => {
    // Drop cached photos that were replaced or deleted elsewhere.
    for (const [k, p] of cacheRef.current) {
      if (next.get(k) !== p.updated_at) cacheRef.current.delete(k);
    }
    indexRef.current = next;
    setIndex(next);
  };

  const canLoad = !isCloudMode || (cloudStatus === 'ready' && !!currentUser);

  const refreshIndex = useCallback(async () => {
    if (!canLoad) return;
    try {
      const rows = await photoBackend.listIndex();
      applyIndex(new Map(rows.map((r) => [r.id, r.updated_at])));
    } catch (err) {
      // Photos are optional: if they cannot be loaded, everything else keeps working.
      console.warn('Item photos unavailable:', (err as Error).message);
    } finally {
      setIndexReady(true);
    }
  }, [canLoad]);

  useEffect(() => {
    if (!canLoad) {
      applyIndex(new Map());
      setIndexReady(false);
      return;
    }
    refreshIndex();
    const onChanged = () => {
      cacheRef.current.clear();
      refreshIndex();
    };
    const onFocus = () => {
      if (document.visibilityState === 'visible') refreshIndex();
    };
    window.addEventListener(PHOTOS_CHANGED_EVENT, onChanged);
    window.addEventListener('focus', onFocus);
    const timer = isCloudMode ? window.setInterval(onFocus, 120_000) : undefined;
    return () => {
      window.removeEventListener(PHOTOS_CHANGED_EVENT, onChanged);
      window.removeEventListener('focus', onFocus);
      if (timer) window.clearInterval(timer);
    };
  }, [canLoad, refreshIndex, isCloudMode]);

  const remember = (p: ItemPhoto) => {
    const c = cacheRef.current;
    c.delete(p.id);
    c.set(p.id, p);
    while (c.size > CACHE_LIMIT) c.delete(c.keys().next().value as string);
  };

  const hasPhoto = useCallback(
    (ownerType: PhotoOwnerType, ownerId: string | null | undefined) => !!ownerId && index.has(photoKey(ownerType, ownerId)),
    [index]
  );

  const resolveKey = useCallback(
    (stockItemId: string | null | undefined, productId: string | null | undefined) => {
      if (stockItemId && index.has(photoKey('stock_item', stockItemId))) return photoKey('stock_item', stockItemId);
      if (productId && index.has(photoKey('product', productId))) return photoKey('product', productId);
      return null;
    },
    [index]
  );

  /** Collects requests made in the same moment into one database query. */
  const fetchBatched = (keys: string[]): Promise<Map<string, ItemPhoto>> => {
    if (!batchRef.current) {
      const batch = { keys: new Set<string>(), waiters: [] as ((m: Map<string, ItemPhoto>) => void)[], fail: [] as ((e: unknown) => void)[] };
      batchRef.current = batch;
      window.setTimeout(async () => {
        batchRef.current = null;
        try {
          const rows = await photoBackend.getMany(Array.from(batch.keys));
          const map = new Map(rows.map((r) => [r.id, r]));
          rows.forEach(remember);
          batch.waiters.forEach((w) => w(map));
        } catch (err) {
          batch.fail.forEach((f) => f(err));
        }
      }, 0);
    }
    const batch = batchRef.current;
    keys.forEach((k) => batch.keys.add(k));
    return new Promise((resolve, reject) => {
      batch.waiters.push(resolve);
      batch.fail.push(reject);
    });
  };

  const getPhotos = useCallback(async (keys: string[]) => {
    const out = new Map<string, ItemPhoto>();
    const missing: string[] = [];
    for (const k of new Set(keys)) {
      const want = indexRef.current.get(k);
      if (!want) continue; // no photo for this item
      const cached = cacheRef.current.get(k);
      if (cached && cached.updated_at === want) out.set(k, cached);
      else missing.push(k);
    }
    if (missing.length) {
      const pending = missing.map((k) => {
        let p = inflightRef.current.get(k);
        if (!p) {
          p = fetchBatched([k])
            .then((m) => m.get(k) || null)
            .finally(() => inflightRef.current.delete(k));
          inflightRef.current.set(k, p);
        }
        return p.then((photo) => (photo ? out.set(k, photo) : null)).catch((err) => console.warn('Photo not loaded', k, err));
      });
      await Promise.all(pending);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const peek = useCallback((key: string) => {
    const want = indexRef.current.get(key);
    const cached = cacheRef.current.get(key);
    return cached && cached.updated_at === want ? cached : undefined;
  }, []);

  const saveCompressed = useCallback(
    async (ownerType: PhotoOwnerType, ownerId: string, img: CompressedImage) => {
      const saved = await photoBackend.save({
        id: photoKey(ownerType, ownerId),
        owner_type: ownerType,
        owner_id: ownerId,
        data_url: img.dataUrl,
        mime_type: img.mimeType,
        width: img.width,
        height: img.height,
        created_by: currentUser?.name || '',
      });
      remember(saved);
      const next = new Map(indexRef.current);
      next.set(saved.id, saved.updated_at);
      applyIndex(next);
      setVersion((v) => v + 1);
      return saved;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentUser?.name]
  );

  const savePhoto = useCallback(
    async (ownerType: PhotoOwnerType, ownerId: string, source: Blob | HTMLCanvasElement) =>
      saveCompressed(ownerType, ownerId, await compressImage(source)),
    [saveCompressed]
  );

  const removePhoto = useCallback(async (ownerType: PhotoOwnerType, ownerId: string) => {
    await photoBackend.remove(ownerType, ownerId);
    const key = photoKey(ownerType, ownerId);
    cacheRef.current.delete(key);
    const next = new Map(indexRef.current);
    next.delete(key);
    applyIndex(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportAllPhotos = useCallback(async () => {
    try {
      return await photoBackend.getAll();
    } catch (err) {
      console.warn('Photos not included in backup:', err);
      return [];
    }
  }, []);

  const restorePhotos = useCallback(async (photos: unknown) => {
    if (!Array.isArray(photos)) return 0;
    const valid = photos.filter(isValidBackupPhoto);
    if (!valid.length) return 0;
    const n = await photoBackend.restore(valid);
    announcePhotosChanged();
    return n;
  }, []);

  const value = useMemo<PhotoContextValue>(
    () => ({
      index,
      indexReady,
      hasPhoto,
      resolveKey,
      getPhotos,
      peek,
      savePhoto,
      saveCompressed,
      removePhoto,
      exportAllPhotos,
      restorePhotos,
      refreshIndex,
    }),
    [index, indexReady, hasPhoto, resolveKey, getPhotos, peek, savePhoto, saveCompressed, removePhoto, exportAllPhotos, restorePhotos, refreshIndex]
  );

  return <PhotoContext.Provider value={value}>{children}</PhotoContext.Provider>;
};

export function usePhotos(): PhotoContextValue {
  const ctx = useContext(PhotoContext);
  if (!ctx) throw new Error('usePhotos must be used inside PhotoProvider');
  return ctx;
}

/**
 * The photo to show for a stock unit / product (stock unit's own photo first,
 * then the product's). Returns null when the item has no photo.
 */
export function useItemPhoto(stockItemId: string | null | undefined, productId: string | null | undefined): ItemPhoto | null {
  const { resolveKey, getPhotos, peek, index } = usePhotos();
  const key = resolveKey(stockItemId, productId);
  const stamp = key ? index.get(key) : undefined; // changes when the photo is replaced
  const [photo, setPhoto] = useState<ItemPhoto | null>(() => (key ? peek(key) || null : null));
  useEffect(() => {
    if (!key) {
      setPhoto(null);
      return;
    }
    const cached = peek(key);
    if (cached) {
      setPhoto(cached);
      return;
    }
    let alive = true;
    setPhoto(null);
    getPhotos([key]).then((m) => {
      if (alive) setPhoto(m.get(key) || null);
    });
    return () => {
      alive = false;
    };
  }, [key, stamp, getPhotos, peek]);
  return photo;
}

/** Photos for many lines at once (e.g. a bill), keyed by the caller's line id. */
export function useLinePhotos(
  lines: { lineId: string; stockItemId: string | null | undefined; productId: string | null | undefined }[]
): Map<string, ItemPhoto> {
  const { resolveKey, getPhotos, index } = usePhotos();
  const wanted = lines.map((l) => [l.lineId, resolveKey(l.stockItemId, l.productId)] as const);
  const signature = wanted.map(([id, k]) => `${id}=${k || ''}@${k ? index.get(k) : ''}`).join('|');
  const [result, setResult] = useState<Map<string, ItemPhoto>>(new Map());
  useEffect(() => {
    const keys = wanted.map(([, k]) => k).filter((k): k is string => !!k);
    if (!keys.length) {
      setResult(new Map());
      return;
    }
    let alive = true;
    getPhotos(keys).then((m) => {
      if (!alive) return;
      const out = new Map<string, ItemPhoto>();
      for (const [id, k] of wanted) {
        const p = k ? m.get(k) : undefined;
        if (p) out.set(id, p);
      }
      setResult(out);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, getPhotos]);
  return result;
}
