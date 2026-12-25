// The operator Library's Albums and Artists views: a listing and a page for
// each, over the catalogue music/library-catalogue.ts builds from the library
// mirror. Track rows are Browse's rows (library.adminRow), never-play tracks
// listed and badged, the station archive left out.
//
// An album page lists the record in its running order. The mirror stores no
// disc or track number, so the order comes from the music server's album, the
// read `POST /dj/queue-block` queues from, through the same sort
// (block-queue.orderAlbumTracks): the page shows the order the block airs in.
// When the music server cannot answer, the mirror's rows are listed by title
// with both numbers null.
//
// Every track row carries likeCount and likedByOperator, stamped by
// likes.annotate in the route as Browse does: recordRow and songRow build on
// library.adminRow, which pick paths share (music.md, #2465).
import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import * as library from '../../music/library.js';
import * as blocklist from '../../music/blocklist.js';
import * as likes from '../../broadcast/likes.js';
import * as db from '../../music/library-db.js';
import * as subsonic from '../../music/subsonic.js';
import * as catalogue from '../../music/library-catalogue.js';
import { orderAlbumTracks, type BlockSong } from '../../broadcast/block-queue.js';
import { parseIntSafe } from './params.js';

export const router = express.Router();

// An artist's tracks come a page at a time: "Various Artists" can lead half a
// library, and each row here is a wide-row read on the controller's only
// thread (#1937). One page is the browse page's most.
const ARTIST_TRACKS_PAGE = 200;

function listOpts(q: Record<string, unknown>): catalogue.ListOpts {
  return {
    q: typeof q.q === 'string' ? q.q : null,
    sort: typeof q.sort === 'string' ? q.sort : null,
    limit: parseIntSafe(q.limit, null),
    offset: parseIntSafe(q.offset, null),
  };
}

type TrackRecord = NonNullable<ReturnType<typeof db.getTrack>>;

// Browse's row, plus the two ids a client needs to open the track's album and
// artist. The never-play verdict is read off the record, which carries those
// ids and every tag list a rule reads, so an album or artist entry matches by
// id rather than by name.
function recordRow(rec: TrackRecord) {
  return {
    ...library.adminRow(rec),
    albumId: rec.albumId,
    artistId: rec.artistId,
    blockedBy: blocklist.hitOf(rec),
  };
}

// A track the music server lists on the album and the mirror has not walked
// yet: the same row, built by the same mapper, with nothing measured.
function songRow(song: BlockSong) {
  const genres = subsonic.songGenres(song as { genres?: unknown; genre?: unknown });
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    ...library.adminRow({
      id: String(song.id),
      title: str(song.title),
      artist: str(song.artist),
      album: str(song.album),
      year: num(song.year),
      originalYear: null,
      originalYearSource: null,
      isCompilation: null,
      eraUntrusted: null,
      genres,
      genre: genres[0] ?? null,
      language: null,
      durationSec: num(song.duration),
      moods: [],
      energy: null,
      source: null,
      taggedAt: null,
      bpm: null,
      musicalKey: null,
      loudnessLufs: null,
      pace: null,
      vocalRanges: null,
      vocalRangesInvalid: false,
      tailVocalRanges: null,
      tailVocalRangesInvalid: false,
      explicitStatus: db.normaliseExplicitStatus((song as { explicitStatus?: unknown }).explicitStatus),
    }),
    albumId: str(song.albumId),
    artistId: str(song.artistId),
    blockedBy: blocklist.hitOf(song),
  };
}

// A disc or track number as the music server gave it; null when it gave none.
const position = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

router.get('/library/albums', requireAdmin, async (req, res) => {
  try {
    await library.load();
    res.json(catalogue.listAlbums(await catalogue.getCatalogue(), listOpts(req.query || {})));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/library/albums/:id', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const cat = await catalogue.getCatalogue();
    const id = String(req.params.id);
    const album = cat.albumById.get(id);
    // Only an id the mirror holds is sent on to the music server.
    if (!album) return res.status(404).json({ error: 'this album is not in the library' });

    let songs: BlockSong[] = [];
    try {
      songs = orderAlbumTracks((await subsonic.getAlbum(id, { includeBlocked: true }) as BlockSong[]).filter(s => s?.id));
    } catch { /* the mirror answers below */ }

    let tracks;
    if (songs.length) {
      const records = new Map(db.getTracksByIds(songs.map(s => String(s.id))).map(r => [r.id, r]));
      tracks = songs.map((song) => {
        const rec = records.get(String(song.id));
        return {
          ...(rec ? recordRow(rec) : songRow(song)),
          discNumber: position(song.discNumber),
          trackNumber: position(song.track),
        };
      });
    } else {
      tracks = db.getTracksByIds(catalogue.albumTrackIdsByTitle(cat, id))
        .map(rec => ({ ...recordRow(rec), discNumber: null, trackNumber: null }));
    }

    await likes.load();
    res.json({
      album,
      tracks: likes.annotate(tracks),
      genres: catalogue.topValues(tracks.map(t => t.genres)),
      moods: catalogue.topValues(tracks.map(t => t.moods)),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/library/artists', requireAdmin, async (req, res) => {
  try {
    await library.load();
    res.json(catalogue.listArtists(await catalogue.getCatalogue(), listOpts(req.query || {})));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/library/artists/:id', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const cat = await catalogue.getCatalogue();
    const id = String(req.params.id);
    const artist = cat.artistById.get(id);
    if (!artist) return res.status(404).json({ error: 'this artist is not in the library' });

    const limit = Math.min(Math.max(parseIntSafe(req.query?.limit, ARTIST_TRACKS_PAGE), 1), ARTIST_TRACKS_PAGE);
    const offset = Math.max(parseIntSafe(req.query?.offset, 0), 0);
    const ids = catalogue.artistTrackIds(cat, id);
    await likes.load();
    res.json({
      artist,
      albums: cat.artistAlbums.get(id) ?? [],
      tracks: likes.annotate(db.getTracksByIds(ids.slice(offset, offset + limit)).map(recordRow)),
      // Every track of theirs, of which `tracks` is one page.
      total: ids.length,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
