import { visibleReconciledInvoice } from '../invoices/invoice-identity.js';
import { resolveInvoiceSupplier } from '../invoices/supplier-normalization.js';

export const classicVisibleInvoice = `(${visibleReconciledInvoice}) AND (NOT COALESCE(json_extract(i.data,'$.documentOnly'),0) OR NOT EXISTS(
  SELECT 1 FROM fleet_records c WHERE c.kind='invoice' AND c.machine_id=i.machine_id AND c.deleted=0
    AND c.service_id=i.service_id AND json_extract(c.data,'$.sourceSha256')=json_extract(i.data,'$.sha256')
))`;

export function documentKey(machineId, serviceId, source, id) {
  return 'service-documents/fleet-ui/' + [machineId, serviceId, source, id].map(encodeURIComponent).join('/');
}

export function invoiceFile(machineId, row, preview, options = {}) {
  const invoice = JSON.parse(row.data);
  const key = documentKey(machineId, row.service_id, 'invoice', row.record_id);
  if (invoice.documentOnly) {
    const isImage = String(invoice.contentType || '').startsWith('image/');
    return {
      id: row.record_id,
      key,
      name: invoice.name,
      originalName: invoice.name,
      size: invoice.size,
      contentType: invoice.contentType,
      uploadedAt: invoice.uploadedAt,
      uploadId: invoice.uploadId,
      isImageAttachment: isImage,
      canReprocessQr: isImage,
      ...(invoice.qrScanStatus ? { qrScanStatus: invoice.qrScanStatus } : {}),
      ...(invoice.qrValue ? { qrValue: invoice.qrValue } : {}),
      ...(invoice.linkedJobId ? { linkedJobId: invoice.linkedJobId } : {}),
      ...(invoice.contentType === 'application/pdf' ? { cloudPdfRetry: true } : {})
    };
  }
  const { portalTables, sourcePhotoKey, attachmentKey, sourceSha256, ...ocr } = invoice;
  if (!options.preserveRawSupplier) {
    const resolvedSup = resolveInvoiceSupplier({
      supplier: ocr.supplier,
      rawText: invoice.rawText,
      portalTables,
      workshop: options.workshop || '',
      manualWorkshop: options.manualWorkshop === true
    });
    if (resolvedSup.supplier) ocr.supplier = resolvedSup.supplier;
    else if (resolvedSup.replacedRecipient) delete ocr.supplier;
    if (resolvedSup.rawSupplier && !ocr.rawSupplier) ocr.rawSupplier = resolvedSup.rawSupplier;
    if (resolvedSup.needsReview) ocr.supplierNeedsReview = true;
  }
  if (preview && ocr.rawText) {
    delete ocr.rawText;
    ocr.hasRawText = true;
  }
  ocr.confirmedAt = invoice.reviewedAt;
  ocr.reviewStatus = 'confirmed';
  ocr.reviewDocumentKey = key;
  return {
    id: row.record_id,
    key,
    name: invoice.name || 'τιμολόγιο',
    contentType: invoice.contentType || 'application/pdf',
    size: invoice.size,
    uploadedAt: invoice.reviewedAt,
    qrUrl: invoice.qrUrl,
    qrValue: invoice.qrValue,
    ocr,
    ...(sourceSha256 && sourcePhotoKey ? {
      sourcePhoto: {
        key: documentKey(machineId, row.service_id, 'photo', row.record_id),
        name: 'Πρωτότυπο',
        contentType: invoice.matchAuthority==='original-service-pdf'?'application/pdf':
          sourcePhotoKey.endsWith('.png')?'image/png':sourcePhotoKey.endsWith('.webp')?'image/webp':'image/jpeg'
      }
    } : {})
  };
}
