import { ItemPhoto, PhotoOwnerType } from '../types/database';
import { supabase } from './cloud';

/**
 * Item photo storage.
 *
 * - Online Mode: the `item_photos` table in Supabase. It is NOT part of the
 *   bulk data load; photos are fetched only when a screen needs them, and only
 *   the small "which items have a photo" index is loaded up front. Writes go
 *   through the save_item_photo / delete_item_photo database functions.
 * - Local Mode: the browser's IndexedDB (localStorage is far too small for
 *   pictures), in the `sirija_photos` database.
 *
 * Each photo's id is `${owner_type}:${owner_id}`, e.g. "stock_item:STK-1001"
 * or "product:prod_ab12cd", so a photo is always tied to exactly one item.
 */

export function photoKey(ownerType: PhotoOwnerType, ownerId: string): string {
  return `${ownerType}:${ownerId}`;
}

export interface PhotoIndexEntry {
  id: string;
  updated_at: string;
}

export interface PhotoBackend {
  listIndex(): Promise<PhotoIndexEntry[]>;
  getMany(ids: string[]): Promise<ItemPhoto[]>;
  getAll(): Promise<ItemPhoto[]>;
  save(photo: Omit<ItemPhoto, 'created_at' | 'updated_at' | 'size_bytes' | 'created_by'> & { created_by: string }): Promise<ItemPhoto>;
  remove(ownerType: PhotoOwnerType, ownerId: string): Promise<void>;
  /** Local Mode only: wipe all photos (used when sample data or a backup replaces the shop data). */
  clearAll(): Promise<void>;
  /** Writes photos from a backup file as they are. */
  restore(photos: ItemPhoto[]): Promise<number>;
}

// ---------------------------------------------------------------------------
// Online Mode (Supabase)
// ---------------------------------------------------------------------------

const COLUMNS = 'id, owner_type, product_id, stock_item_id, data_url, mime_type, width, height, size_bytes, created_by, created_at, updated_at';

function fromRow(r: Record<string, unknown>): ItemPhoto {
  const ownerType = r.owner_type as PhotoOwnerType;
  return {
    id: String(r.id),
    owner_type: ownerType,
    owner_id: String(ownerType === 'product' ? r.product_id : r.stock_item_id),
    data_url: String(r.data_url),
    mime_type: String(r.mime_type || 'image/webp'),
    width: Number(r.width) || 0,
    height: Number(r.height) || 0,
    size_bytes: Number(r.size_bytes) || 0,
    created_by: String(r.created_by || ''),
    created_at: String(r.created_at || ''),
    updated_at: String(r.updated_at || ''),
  };
}

function friendlyPhotoError(message: string): string {
  if (/item_photos_product_id_fkey|item_photos_stock_item_id_fkey|not saved yet/i.test(message)) {
    return 'This item is not saved in the database yet. Wait a moment and add the photo again.';
  }
  if (/item_photos_data_url_check|too large/i.test(message)) return 'The photo is too large to save.';
  if (/relation .*item_photos.* does not exist|function .*save_item_photo/i.test(message)) {
    return 'Photos are not set up in the database yet. Run supabase/migrations/2026-12-02_item_photos.sql in Supabase.';
  }
  return message;
}

const PAGE = 1000;

const cloudBackend: PhotoBackend = {
  async listIndex() {
    const client = supabase!;
    const out: PhotoIndexEntry[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await client
        .from('jwms_item_photos')
        .select('id, updated_at')
        .order('id')
        .range(from, from + PAGE - 1);
      if (error) throw new Error(friendlyPhotoError(error.message));
      out.push(...((data || []) as PhotoIndexEntry[]));
      if (!data || data.length < PAGE) break;
    }
    return out;
  },
  async getMany(ids) {
    if (ids.length === 0) return [];
    const { data, error } = await supabase!.from('jwms_item_photos').select(COLUMNS).in('id', ids);
    if (error) throw new Error(friendlyPhotoError(error.message));
    return (data || []).map((r) => fromRow(r as Record<string, unknown>));
  },
  async getAll() {
    const out: ItemPhoto[] = [];
    for (let from = 0; ; from += 200) {
      const { data, error } = await supabase!.from('jwms_item_photos').select(COLUMNS).order('id').range(from, from + 199);
      if (error) throw new Error(friendlyPhotoError(error.message));
      out.push(...(data || []).map((r) => fromRow(r as Record<string, unknown>)));
      if (!data || data.length < 200) break;
    }
    return out;
  },
  async save(photo) {
    const { error } = await supabase!.rpc('jwms_save_item_photo', {
      p_owner_type: photo.owner_type,
      p_owner_id: photo.owner_id,
      p_data_url: photo.data_url,
      p_mime_type: photo.mime_type,
      p_width: photo.width,
      p_height: photo.height,
    });
    if (error) throw new Error(friendlyPhotoError(error.message));
    const [saved] = await this.getMany([photoKey(photo.owner_type, photo.owner_id)]);
    if (!saved) throw new Error('The photo was saved but could not be read back. Please refresh.');
    return saved;
  },
  async remove(ownerType, ownerId) {
    const { error } = await supabase!.rpc('jwms_delete_item_photo', { p_owner_type: ownerType, p_owner_id: ownerId });
    if (error) throw new Error(friendlyPhotoError(error.message));
  },
  async clearAll() {
    // In Online Mode reset_business_data() already removes photos in the database.
  },
  async restore(photos) {
    let n = 0;
    for (const p of photos) {
      try {
        await this.save({ ...p });
        n += 1;
      } catch (err) {
        console.warn('Photo not restored', p.id, err);
      }
    }
    return n;
  },
};

// ---------------------------------------------------------------------------
// Local Mode (IndexedDB)
// ---------------------------------------------------------------------------

const IDB_NAME = 'sirija_photos';
const IDB_STORE = 'item_photos';
let idbPromise: Promise<IDBDatabase> | null = null;

function openIdb(): Promise<IDBDatabase> {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('This browser cannot store photos (IndexedDB is not available).'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Could not open photo storage.'));
    });
    idbPromise.catch(() => {
      idbPromise = null;
    });
  }
  return idbPromise;
}

function idbRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openIdb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, mode);
        const req = run(tx.objectStore(IDB_STORE));
        let result: T;
        req.onsuccess = () => {
          result = req.result;
        };
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || req.error || new Error('Photo storage error.'));
        tx.onabort = () => reject(tx.error || new Error('Photo storage was full or blocked.'));
      })
  );
}

const localBackend: PhotoBackend = {
  async listIndex() {
    const all = await idbRequest<ItemPhoto[]>('readonly', (s) => s.getAll() as IDBRequest<ItemPhoto[]>);
    return all.map((p) => ({ id: p.id, updated_at: p.updated_at }));
  },
  async getMany(ids) {
    const out: ItemPhoto[] = [];
    for (const id of ids) {
      const p = await idbRequest<ItemPhoto | undefined>('readonly', (s) => s.get(id) as IDBRequest<ItemPhoto | undefined>);
      if (p) out.push(p);
    }
    return out;
  },
  async getAll() {
    return idbRequest<ItemPhoto[]>('readonly', (s) => s.getAll() as IDBRequest<ItemPhoto[]>);
  },
  async save(photo) {
    const id = photoKey(photo.owner_type, photo.owner_id);
    const existing = (await this.getMany([id]))[0];
    const now = new Date().toISOString();
    const saved: ItemPhoto = {
      ...photo,
      id,
      size_bytes: Math.floor(((photo.data_url.length - photo.data_url.indexOf(',') - 1) * 3) / 4),
      created_at: existing?.created_at || now,
      updated_at: now,
    };
    await idbRequest('readwrite', (s) => s.put(saved));
    return saved;
  },
  async remove(ownerType, ownerId) {
    await idbRequest('readwrite', (s) => s.delete(photoKey(ownerType, ownerId)));
  },
  async clearAll() {
    await idbRequest('readwrite', (s) => s.clear());
  },
  async restore(photos) {
    let n = 0;
    for (const p of photos) {
      if (!isValidBackupPhoto(p)) continue;
      await idbRequest('readwrite', (s) => s.put({ ...p, id: photoKey(p.owner_type, p.owner_id) }));
      n += 1;
    }
    return n;
  },
};

export function isValidBackupPhoto(p: unknown): p is ItemPhoto {
  const x = p as ItemPhoto;
  return (
    !!x &&
    (x.owner_type === 'product' || x.owner_type === 'stock_item') &&
    typeof x.owner_id === 'string' &&
    typeof x.data_url === 'string' &&
    /^data:image\/(webp|jpeg|png);base64,/.test(x.data_url)
  );
}

export const photoBackend: PhotoBackend = supabase ? cloudBackend : localBackend;

/** Fired whenever photos change outside the photo context (e.g. data reset or restore). */
export const PHOTOS_CHANGED_EVENT = 'sirija:photos-changed';
export function announcePhotosChanged(): void {
  window.dispatchEvent(new Event(PHOTOS_CHANGED_EVENT));
}
