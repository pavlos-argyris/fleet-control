CREATE INDEX fleet_invoice_service ON fleet_records (machine_id, service_id, record_id)
  WHERE kind='invoice' AND deleted=0;
CREATE INDEX fleet_baseline_service_files ON fleet_baseline_document_links (machine_id, service_id, file_key);
