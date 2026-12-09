import { AttachmentOwnerType, InvoiceAttachment } from '../types/database';
import { supabase } from './cloud';

/**
 * One optional photo per sales bill / purchase (for example a Pine Labs slip).
 *
 * - Online Mode: table jwms_invoice_attachments, read on demand (never part of
 *   the main data load); written through jwms_save_invoice_attachment /
 *   jwms_delete_invoice_attachment, which also add an audit log entry.
 * - Local Mode: the browser's IndexedDB (database `sirija_attachments`).
 *
 * The picture is compressed before it is saved (see ATTACHMENT_MAX_DIMENSION);
 * the original file is never stored.
 */

/** Longest side of a saved bill photo: enough to read a card slip or a printed bill. */
export const ATTACHMENT_MAX_DIMENSION = 1600;
/** Aim to keep each saved bill photo under this size. */
export const ATTACHMENT_TARGET_BYTES = 300 * 1024;

export const attachmentKey = (ownerType: AttachmentOwnerType, ownerId: string) => `${ownerType}:${ownerId}`;

export interface AttachmentBackend {
  get(ownerType: AttachmentOwnerType, ownerId: string): Promise<InvoiceAttachment | null>;
  save(a: Pick<InvoiceAttachment, 'owner_type' | 'owner_id' | 'data_url' | 'mime_type' | 'width' | 'height'> & { created_by: string }): Promise<void>;
  remove(ownerType: AttachmentOwnerType, ownerId: string): Promise<void>;
}

function friendly(message: string): string {
  if (/invoice_attachments|save_invoice_attachment/i.test(message) && /does not exist|not find/i.test(message)) {
    return 'Bill attachments are not set up in the database yet. Run supabase/schema.sql again in Supabase.';
  }
  if (/not saved yet/i.test(message)) return 'This bill is not saved in the database yet. Wait a moment and try again.';
  if (/too large|data_url_check/i.test(message)) return 'The picture is too large to save.';
  return message;
}

const cloudBackend: AttachmentBackend = {
  async get(ownerType, ownerId) {
    const { data, error } = await supabase!
      .from('jwms_invoice_attachments')
      .select('id, owner_type, owner_id, data_url, mime_type, width, height, size_bytes, created_by, created_at, updated_at')
      .eq('id', attachmentKey(ownerType, ownerId))
      .maybeSingle();
    if (error) throw new Error(friendly(error.message));
    return (data as InvoiceAttachment | null) ?? null;
  },
  async save(a) {
    const { error } = await supabase!.rpc('jwms_save_invoice_attachment', {
      p_owner_type: a.owner_type,
      p_owner_id: a.owner_id,
      p_data_url: a.data_url,
      p_mime_type: a.mime_type,
      p_width: a.width,
      p_height: a.height,
    });
    if (error) throw new Error(friendly(error.message));
  },
  async remove(ownerType, ownerId) {
    const { error } = await supabase!.rpc('jwms_delete_invoice_attachment', { p_owner_type: ownerType, p_owner_id: ownerId });
    if (error) throw new Error(friendly(error.message));
  },
};

const IDB_NAME = 'sirija_attachments';
const IDB_STORE = 'invoice_attachments';
let idbPromise: Promise<IDBDatabase> | null = null;

function openIdb(): Promise<IDBDatabase> {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('This browser cannot store attachments (IndexedDB is not available).'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Could not open attachment storage.'));
    });
    idbPromise.catch(() => {
      idbPromise = null;
    });
  }
  return idbPromise;
}

function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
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
        tx.onerror = () => reject(tx.error || req.error || new Error('Attachment storage error.'));
        tx.onabort = () => reject(tx.error || new Error('Attachment storage was full or blocked.'));
      })
  );
}

const localBackend: AttachmentBackend = {
  async get(ownerType, ownerId) {
    const a = await idb<InvoiceAttachment | undefined>('readonly', (s) => s.get(attachmentKey(ownerType, ownerId)) as IDBRequest<InvoiceAttachment | undefined>);
    return a ?? null;
  },
  async save(a) {
    const id = attachmentKey(a.owner_type, a.owner_id);
    const existing = await this.get(a.owner_type, a.owner_id);
    const now = new Date().toISOString();
    const row: InvoiceAttachment = {
      ...a,
      id,
      size_bytes: Math.floor(((a.data_url.length - a.data_url.indexOf(',') - 1) * 3) / 4),
      created_at: existing?.created_at || now,
      updated_at: now,
    };
    await idb('readwrite', (s) => s.put(row));
  },
  async remove(ownerType, ownerId) {
    await idb('readwrite', (s) => s.delete(attachmentKey(ownerType, ownerId)));
  },
};

export const attachmentBackend: AttachmentBackend = supabase ? cloudBackend : localBackend;
