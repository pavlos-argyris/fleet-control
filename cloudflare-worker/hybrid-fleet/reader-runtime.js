// Text-only runtime adapter for the repository's pinned PDF.js.
// Import the shims before PDF.js evaluates module-level rendering helpers.
// No fake canvas or image renderer: unsupported rendering must fail closed.
import './invoices/reader-runtime-globals.js';
import * as pdfjs from 'pdfjs-dist/build/pdf.mjs';
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
import { createInvoiceReader } from './invoices/invoice-reader.js';

globalThis.pdfjsWorker = { WorkerMessageHandler };

// Service binding only. Do not assign routes, workers.dev or preview URLs.
export default createInvoiceReader({pdfjs});
