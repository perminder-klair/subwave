// What a playlist write answers (POST /playlists, POST /playlists/:id/tracks),
// and how every place that saves one words it.

export interface PlaylistReceipt {
  /** Songs the playlist holds of those sent. Absent on an older controller. */
  added?: number;
  /** Songs its library could not take: in a combined station a playlist lives on one server. */
  skipped?: number;
}

const tracks = (n: number) => `${n.toLocaleString()} track${n === 1 ? '' : 's'}`;

/** How many of the `sent` songs landed. */
export function landedCount(receipt: PlaylistReceipt | null | undefined, sent: number): number {
  return receipt?.added ?? sent;
}

/** The sentence for songs that did not land, or null when all did. */
export function leftOut(receipt: PlaylistReceipt | null | undefined): string | null {
  const n = receipt?.skipped ?? 0;
  if (n <= 0) return null;
  return `${tracks(n)} left out: a playlist only holds tracks from its own library.`;
}
