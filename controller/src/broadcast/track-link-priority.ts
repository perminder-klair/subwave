// Track-linked speech is tied to a specific track and must not lose the seam
// to optional station speech. Only the programme's required opening/closing
// beats (and the atomic show handoff) can own that boundary instead.
export function linkDeferredBy(kind: string | null | undefined): boolean {
  return kind === 'programme-intro'
    || kind === 'programme-outro'
    || kind === 'handoff';
}

export function pendingTalkYieldsLink(kind: string): boolean {
  return linkDeferredBy(kind);
}
