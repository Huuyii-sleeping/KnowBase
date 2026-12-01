/** A published revision authorized by one metadata read, not an ID-only grant. */
export interface PublishedDocumentVersion {
  documentId: string;
  version: number;
}
