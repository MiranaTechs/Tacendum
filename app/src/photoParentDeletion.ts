type PhotoParentDeletion = (msgId: string, direction: 'in' | 'out') => void;
const photoParentDeletions = new Set<PhotoParentDeletion>();

export function subscribePhotoParentDeletion(listener: PhotoParentDeletion): () => void {
  photoParentDeletions.add(listener);
  return () => { photoParentDeletions.delete(listener); };
}

/** Invalidate any mounted viewer as soon as removal of its parent commits. */
export function invalidatePhotoViewerReads(msgId: string, direction: 'in' | 'out'): void {
  for (const listener of photoParentDeletions) listener(msgId, direction);
}
