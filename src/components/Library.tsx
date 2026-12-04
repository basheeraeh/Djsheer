import { FolderOpen, Heart, ListPlus, Loader, Lock, Pause, Play, RefreshCw, Search, Square, Trash } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { camelot } from '../lib/camelot';
import { formatTime } from '../lib/format';
import { preview, stopPreview } from '../spotify/player';
import { enqueue } from '../state/automix';
import { loadTrack } from '../state/deckActions';
import { connectSpotify, forgetOffline, importDropped, importMusic, reconnectFolders, searchSpotify, selectSource } from '../state/libraryActions';
import { toast, useDecks, useLibrary, useSpotify, type SourceId } from '../state/stores';
import { useSourceTracks, type ViewTrack } from '../state/views';
import { Art, DRAG_TYPE, EnergyBar, KeyChip } from './bits';
import { getEngine } from '../audio/engine';
import { pauseYouTube, playOnYouTube, useYouTubeButton } from '../youtube/player';

type SortCol = 'default' | 'title' | 'artist' | 'bpm' | 'key' | 'energy' | 'time';

const ROW = 44;

export async function previewOnSpotify(t: ViewTrack) {
  if (!t.spotifyUri) return;
  const e = getEngine();
  if (e.decks.some((d) => d.playing)) {
    toast('Pause both decks to preview on Spotify. Spotify audio can’t play over your mix.', 'error');
    return;
  }
  try {
    const p = useSpotify.getState().preview;
    void pauseYouTube();
    if (p.playingUri === t.spotifyUri && !p.paused) await stopPreview();
    else await preview(t.spotifyUri, ((t.durationMs ?? 0) / 1000) * 0.35);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error');
  }
}

/** Play a Spotify-only track on YouTube (or pause/resume it if it's already playing there). */
export function playFromYouTube(t: ViewTrack) {
  void playOnYouTube({ uid: t.uid, id: t.spotifyId, title: t.title, artist: t.artist, durationMs: t.durationMs });
}

/** The YouTube button for tracks you only have on Spotify. */
export function YouTubeButton({ t, compact }: { t: ViewTrack; compact?: boolean }) {
  const state = useYouTubeButton(t.uid);
  const label = state === 'playing' ? `Pause ${t.title} on YouTube` : `Play ${t.title} on YouTube`;
  const icon = state === 'finding' ? <Loader size={11} className="spin" /> : state === 'playing' ? <Pause size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" />;
  return (
    <button
      className={`yt-play${compact ? ' compact' : ''}${state === 'playing' ? ' on' : ''}`}
      onClick={() => playFromYouTube(t)}
      disabled={state === 'finding'}
      title={state === 'playing' ? 'Pause YouTube' : 'Play on YouTube'}
      aria-label={label}
    >
      {icon}
      {!compact && 'YouTube'}
    </button>
  );
}

/** Load onto the first deck that isn't playing. */
export function loadToFreeDeck(uid: string) {
  const e = getEngine();
  const free = ([0, 1] as const).find((i) => !e.decks[i].playing && !useDecks.getState().decks[i].uid) ?? ([0, 1] as const).find((i) => !e.decks[i].playing);
  if (free === undefined) return toast('Both decks are playing. Pause one to load another track.', 'error');
  void loadTrack(free, uid);
}

function Sources() {
  const source = useLibrary((s) => s.source);
  const playlists = useLibrary((s) => s.playlists);
  const localCount = useLibrary((s) => Object.keys(s.locals).length);
  const needsReconnect = useLibrary((s) => s.needsReconnect);
  const offline = useLibrary((s) => Object.keys(s.locals).filter((k) => !s.available[k]).length);
  const sp = useSpotify();
  const item = (id: SourceId, label: string, extra?: ReactNode, locked = false) => (
    <button
      key={id}
      className={`source${source === id ? ' on' : ''}${locked ? ' locked' : ''}`}
      onClick={() => void selectSource(id)}
      title={locked ? 'Spotify only shares tracks from playlists you own or collaborate on.' : label}
    >
      <span className="source-name">{label}</span>
      {extra}
    </button>
  );
  return (
    <nav className="sources" aria-label="Music sources">
      <h3>Your files</h3>
      {item('local', 'Local music', <span className="count">{localCount}</span>)}
      <button className="source add" onClick={() => void importMusic()}>
        <FolderOpen size={14} /> Add music folder
      </button>
      {needsReconnect && (
        <button className="source warn" onClick={() => void reconnectFolders()}>
          <RefreshCw size={14} /> Reconnect folder
        </button>
      )}
      {!needsReconnect && offline > 0 && (
        <button className="source" onClick={forgetOffline} title="Forget tracks whose files aren't available right now">
          <Trash size={14} /> Remove {offline} offline
        </button>
      )}
      <h3>Spotify</h3>
      {sp.status !== 'connected' ? (
        <button className="source spotify-connect" onClick={() => void connectSpotify()} disabled={sp.status === 'connecting'}>
          {sp.status === 'connecting' ? 'Connecting…' : 'Connect Spotify'}
        </button>
      ) : (
        <div className="playlist-list">
          {item('find', 'Search Spotify', <Search size={12} />)}
          {sp.likedAvailable && item('liked', 'Liked songs', <Heart size={12} />)}
          {playlists.map((p) => {
            const locked = p.owner.id !== sp.user?.id && !p.collaborative;
            return item(`pl:${p.id}`, p.name, locked ? <Lock size={11} /> : <span className="count">{p.total}</span>, locked);
          })}
        </div>
      )}
    </nav>
  );
}

function sortTracks(list: ViewTrack[], col: SortCol, dir: 1 | -1): ViewTrack[] {
  if (col === 'default') return list;
  const key = (t: ViewTrack): string | number | undefined => {
    switch (col) {
      case 'title':
        return t.title.toLowerCase();
      case 'artist':
        return t.artist.toLowerCase();
      case 'bpm':
        return t.bpm;
      case 'key':
        return t.key ? camelot(t.key).num * 2 + (camelot(t.key).letter === 'B' ? 1 : 0) : undefined;
      case 'energy':
        return t.energy;
      case 'time':
        return t.durationMs;
    }
  };
  return [...list].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka === undefined) return 1;
    if (kb === undefined) return -1;
    return (ka < kb ? -1 : ka > kb ? 1 : 0) * dir;
  });
}

function Status({ t }: { t: ViewTrack }) {
  if (t.status === 'analyzing') return <span className="badge busy">Analysing</span>;
  if (t.status === 'pending' && t.playable) return <span className="badge">Queued</span>;
  if (t.status === 'error') return <span className="badge bad">Unreadable</span>;
  if (t.playable) return <span className="badge ready">Ready</span>;
  if (t.localKey) return <span className="badge">Offline</span>;
  if (t.spotifyId) return <span className="badge spotify">Spotify only</span>;
  return null;
}

export function Library() {
  const source = useLibrary((s) => s.source);
  const query = useLibrary((s) => s.query);
  const findQuery = useLibrary((s) => s.findQuery);
  const finding = source === 'find';
  const selected = useLibrary((s) => s.selected);
  const loadState = useLibrary((s) => (s.source === 'local' ? null : s.tracks[s.source]));
  const scan = useLibrary((s) => s.scan);
  const playlists = useLibrary((s) => s.playlists);
  const previewUri = useSpotify((s) => (s.preview.paused ? null : s.preview.playingUri));
  const tracks = useSourceTracks(source);
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'default', dir: 1 });
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(400);
  const [fileOver, setFileOver] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    wrap.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [source]);

  const rows = useMemo(() => {
    // Search results already match what was typed; other sources filter here.
    const q = finding ? '' : query.trim().toLowerCase();
    const filtered = q ? tracks.filter((t) => `${t.title} ${t.artist} ${t.album ?? ''}`.toLowerCase().includes(q)) : tracks;
    return sortTracks(filtered, sort.col, sort.dir);
  }, [tracks, query, sort, finding]);

  const first = Math.max(0, Math.floor(scrollTop / ROW) - 6);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW) + 6);

  const header = (col: SortCol, label: string, cls: string) => (
    <button
      className={`th ${cls}${sort.col === col ? ' sorted' : ''}`}
      onClick={() => setSort((s) => (s.col === col ? (s.dir === 1 ? { col, dir: -1 } : { col: 'default', dir: 1 }) : { col, dir: 1 }))}
      aria-sort={sort.col === col ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
    >
      {label}
      {sort.col === col ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
    </button>
  );

  const sourceName =
    source === 'local' ? 'Local music' : source === 'liked' ? 'Liked songs' : finding ? 'Search Spotify' : playlists.find((p) => `pl:${p.id}` === source)?.name ?? 'Playlist';

  let empty: ReactNode = null;
  if (finding && !findQuery.trim())
    empty = (
      <p className="empty">
        Type a song or artist, or paste a Spotify track link. Play what you find from YouTube, or add the file to your music folder to mix it.
      </p>
    );
  else if (loadState === 'loading') empty = <p className="empty">{finding ? 'Searching Spotify…' : 'Loading tracks from Spotify…'}</p>;
  else if (loadState && !Array.isArray(loadState)) empty = <p className="empty">{loadState.error}</p>;
  else if (!tracks.length && source === 'local')
    empty = (
      <div className="empty">
        <p>Add a music folder to start mixing. Djsheer works out BPM, key and beatgrids on your computer; nothing is uploaded.</p>
        <button className="btn primary" onClick={() => void importMusic()}>
          <FolderOpen size={15} /> Add music folder
        </button>
      </div>
    );
  else if (!rows.length) empty = <p className="empty">No tracks match “{finding ? findQuery.trim() : query}”.</p>;

  const onFileDrop = (e: DragEvent) => {
    setFileOver(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    void importDropped(Array.from(e.dataTransfer.files));
  };

  return (
    <section
      className={`library panel${fileOver ? ' file-over' : ''}`}
      aria-label="Library"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setFileOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setFileOver(false);
      }}
      onDrop={onFileDrop}
    >
      <Sources />
      <div className="tracklist">
        <div className="lib-toolbar">
          <h2>{sourceName}</h2>
          <span className="lib-count">{rows.length} tracks</span>
          {scan.active && (
            <span className="scan" role="status">
              <span className="scan-bar" style={{ width: `${(scan.done / Math.max(1, scan.total)) * 100}%` }} />
              Analysing {scan.done + 1} of {scan.total}
            </span>
          )}
          {source !== 'local' && !finding && (
            <button className="icon-btn" onClick={() => void selectSource(source, true)} title="Reload from Spotify" aria-label="Reload playlist">
              <RefreshCw size={14} />
            </button>
          )}
          <label className="search">
            <Search size={14} />
            {finding ? (
              <input
                value={findQuery}
                placeholder="Search Spotify or paste a track link"
                onChange={(e) => searchSpotify(e.target.value)}
                aria-label="Search Spotify"
                autoFocus
              />
            ) : (
              <input value={query} placeholder="Search title, artist, album" onChange={(e) => useLibrary.setState({ query: e.target.value })} aria-label="Search tracks" />
            )}
          </label>
        </div>
        <div className="thead">
          <span className="c-art" />
          {header('title', 'Title', 'c-title')}
          {header('bpm', 'BPM', 'c-bpm')}
          {header('key', 'Key', 'c-key')}
          {header('energy', 'Energy', 'c-energy')}
          {header('time', 'Time', 'c-time')}
          <span className="th c-status">Status</span>
          <span className="th c-act" />
        </div>
        <div className="tbody" ref={wrap} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
          {empty ?? (
            <div style={{ height: rows.length * ROW, position: 'relative' }}>
              {rows.slice(first, last).map((t, i) => {
                const idx = first + i;
                return (
                  <div
                    key={t.uid}
                    className={`row${selected === t.uid ? ' sel' : ''}${t.playable ? '' : ' dim'}`}
                    style={{ top: idx * ROW, height: ROW }}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_TYPE, t.uid);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => useLibrary.setState({ selected: t.uid })}
                    onDoubleClick={() => (t.playable || !t.spotifyUri ? loadToFreeDeck(t.uid) : playFromYouTube(t))}
                  >
                    <span className="c-art">
                      <Art src={t.art} size={32} />
                    </span>
                    <span className="c-title">
                      <strong>{t.title}</strong>
                      <small>{t.artist}</small>
                    </span>
                    <span className="c-bpm num" title={t.dataFrom === 'reccobeats' ? 'From ReccoBeats' : t.dataFrom === 'analysis' ? 'Analysed from your file' : undefined}>
                      {t.bpm ? t.bpm.toFixed(1) : '—'}
                    </span>
                    <span className="c-key">
                      <KeyChip k={t.key} size="sm" />
                    </span>
                    <span className="c-energy">
                      <EnergyBar value={t.energy} />
                    </span>
                    <span className="c-time num">{t.durationMs ? formatTime(t.durationMs / 1000) : '—'}</span>
                    <span className="c-status">
                      <Status t={t} />
                    </span>
                    <span className="c-act">
                      {!t.playable && t.spotifyUri ? (
                        <YouTubeButton t={t} />
                      ) : (
                        <>
                          <button className="load a" disabled={!t.playable} onClick={() => void loadTrack(0, t.uid)} title="Load on deck A">
                            A
                          </button>
                          <button className="load b" disabled={!t.playable} onClick={() => void loadTrack(1, t.uid)} title="Load on deck B">
                            B
                          </button>
                          <button className="icon-btn" disabled={!t.playable} onClick={() => enqueue([t.uid])} title="Add to Auto Mix queue" aria-label="Add to Auto Mix queue">
                            <ListPlus size={14} />
                          </button>
                        </>
                      )}
                      {t.spotifyUri && (
                        <button className="icon-btn" onClick={() => void previewOnSpotify(t)} title="Preview on Spotify" aria-label="Preview on Spotify">
                          {previewUri === t.spotifyUri ? <Square size={12} fill="currentColor" /> : <Play size={13} />}
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
