import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, Maximize2, Paperclip, Trash2, X } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { ATTACHMENT_MAX_DIMENSION, ATTACHMENT_TARGET_BYTES, attachmentBackend } from '../lib/attachments';
import { AttachmentOwnerType, InvoiceAttachment } from '../types/database';
import { compressImage, formatBytes } from '../utils/image';
import { ConfirmDialog } from './ConfirmDialog';

interface Props {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  /** Bill number, for the history log. */
  billNumber: string;
  /** May the signed-in user add, replace or remove the photo? */
  canEdit: boolean;
}

/**
 * Optional photo of a bill (for example the Pine Labs card slip). Shown on the
 * bill's View screen; it can be opened full size, replaced or removed.
 */
export const InvoiceAttachmentPanel: React.FC<Props> = ({ ownerType, ownerId, billNumber, canEdit }) => {
  const { currentUser, notify, logAttachmentChange } = useStore();
  const [attachment, setAttachment] = useState<InvoiceAttachment | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fullSize, setFullSize] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setAttachment(await attachmentBackend.get(ownerType, ownerId));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [ownerType, ownerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const img = await compressImage(file, ATTACHMENT_MAX_DIMENSION, ATTACHMENT_TARGET_BYTES);
      const replaced = !!attachment;
      await attachmentBackend.save({
        owner_type: ownerType,
        owner_id: ownerId,
        data_url: img.dataUrl,
        mime_type: img.mimeType,
        width: img.width,
        height: img.height,
        created_by: currentUser?.name || '',
      });
      logAttachmentChange(ownerType, ownerId, billNumber, replaced ? 'Attachment replaced' : 'Attachment added');
      notify('success', `Photo saved (${formatBytes(img.bytes)}).`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setConfirmRemove(false);
    setBusy(true);
    setError('');
    try {
      await attachmentBackend.remove(ownerType, ownerId);
      logAttachmentChange(ownerType, ownerId, billNumber, 'Attachment removed');
      setAttachment(null);
      notify('info', 'Photo removed from this bill.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="no-print rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <Paperclip className="h-4 w-4 text-slate-500" /> Attachment
          <span className="font-normal text-slate-500">(optional photo, e.g. {ownerType === 'purchase' ? 'supplier invoice' : 'card machine slip'})</span>
        </h3>
        {canEdit && !loading && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5" /> {attachment ? 'Replace' : 'Upload photo'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => cameraRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:hidden"
            >
              <Camera className="h-3.5 w-3.5" /> Camera
            </button>
            {attachment && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </button>
            )}
          </div>
        )}
      </div>

      <div className="mt-3">
        {loading || busy ? (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> {busy ? 'Saving…' : 'Loading…'}
          </div>
        ) : attachment ? (
          <button
            type="button"
            onClick={() => setFullSize(true)}
            className="group relative inline-block overflow-hidden rounded-lg border border-slate-200"
            title="Open full size"
          >
            <img src={attachment.data_url} alt={`Attachment of ${billNumber}`} className="h-40 w-auto max-w-full object-contain" />
            <span className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded bg-slate-900/75 px-2 py-1 text-[11px] font-semibold text-white">
              <Maximize2 className="h-3 w-3" /> Full size
            </span>
          </button>
        ) : (
          <p className="text-sm text-slate-500">No photo attached{canEdit ? '.' : ' to this bill.'}</p>
        )}
        {attachment && !loading && (
          <p className="mt-1.5 text-xs text-slate-500">
            {attachment.width}×{attachment.height}px · {formatBytes(attachment.size_bytes)}
            {attachment.created_by ? ` · by ${attachment.created_by}` : ''}
          </p>
        )}
        {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
      </div>

      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFile} />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} />

      {fullSize && attachment && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          onClick={() => setFullSize(false)}
          role="dialog"
          aria-label="Attachment full size"
        >
          <button
            type="button"
            onClick={() => setFullSize(false)}
            className="absolute right-4 top-4 rounded-full bg-white/90 p-2 text-slate-800 hover:bg-white"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
          <img src={attachment.data_url} alt={`Attachment of ${billNumber}`} className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      )}

      <ConfirmDialog
        open={confirmRemove}
        title="Remove the photo?"
        description={`The photo attached to ${billNumber} will be deleted. This cannot be undone.`}
        confirmLabel="Remove Photo"
        danger
        onCancel={() => setConfirmRemove(false)}
        onConfirm={remove}
      />
    </section>
  );
};
