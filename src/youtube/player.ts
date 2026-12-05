// Plays Spotify-only tracks on YouTube's own site: in Djsheer's YouTube window on desktop, in a
// new tab in the browser. Embedding isn't used because most label music refuses to play in
// embedded players outside youtube.com. The audio stays on YouTube, never in the decks.
import { create } from 'zustand';
import { stopPreview } from '../spotify/player';
import { toast, useSettings, useSpotify } from '../state/stores';
import { cachedMatches, findOnYouTube, youtubeSearchUrl, type YtTrack } from './search';

interface YouTubeBridge {
  open(url: string): Promise<boolean>;
  pause(): Promise<boolean>;
  resume(): Promise<boolean>;
  onState(cb: (s: { open: boolean; playing: boolean }) => void): () => void;
}

declare global {
  interface Window {
    /** Set by the desktop app's preload script. */
    djsheerDesktop?: { youtube: YouTubeBridge };
  }
}

const bridge = (): YouTubeBridge | undefined => window.djsheerDesktop?.youtube;

export interface YtRequest extends YtTrack {
  uid: string;
}

interface YtState {
  /** The track last sent to the YouTube window, while that window is open. */
  uid: string | null;
  open: boolean;
  playing: boolean;
  /** The track being looked up right now. */
  finding: string | null;
}

export const useYouTube = create<YtState>(() => ({ uid: null, open: false, playing: false, finding: null }));

let wired = false;
export function initYouTube() {
  if (wired) return;
  wired = true;
  bridge()?.onState(({ open, playing }) => useYouTube.setState(open ? { open, playing } : { open, playing, uid: null }));
}

const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

let tipShown = false;

/** Play a track on YouTube, or pause/resume it if it's the one already in the YouTube window. */
export async function playOnYouTube(t: YtRequest) {
  const yt = bridge();
  const s = useYouTube.getState();
  if (s.finding) return;
  if (yt && s.open && s.uid === t.uid) {
    if (s.playing) await yt.pause();
    else await yt.resume();
    return;
  }

  const p = useSpotify.getState().preview;
  if (p.playingUri && !p.paused) await stopPreview().catch(() => undefined);

  // With an API key (or a match found earlier) go straight to the video; otherwise to a search.
  let url = youtubeSearchUrl(t);
  const key = useSettings.getState().youtubeKey.trim();
  if (key || cachedMatches(t)?.length) {
    useYouTube.setState({ finding: t.uid });
    try {
      const [best] = await findOnYouTube(t, key);
      if (best) url = watchUrl(best.videoId);
      else toast('YouTube found no clear match, so here’s its search instead.');
    } catch (e) {
      toast(`${e instanceof Error ? e.message : String(e)} Showing YouTube’s search instead.`, 'error');
    } finally {
      useYouTube.setState({ finding: null });
    }
  } else if (!tipShown) {
    tipShown = true;
    toast('Pick the right video from YouTube’s results. Add a YouTube API key in Settings to skip straight to the best match.');
  }

  await openUrl(url, t.uid);
}

async function openUrl(url: string, uid: string) {
  const yt = bridge();
  if (yt) {
    useYouTube.setState({ uid });
    await yt.open(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

/** The YouTube tab's uid for a video, so its play button can show its state. */
export const videoUid = (videoId: string) => `yt:${videoId}`;

/** Play a YouTube video from the YouTube tab, or pause/resume it if it's already playing. */
export async function playVideo(videoId: string) {
  const uid = videoUid(videoId);
  const yt = bridge();
  const s = useYouTube.getState();
  if (yt && s.open && s.uid === uid) {
    if (s.playing) await yt.pause();
    else await yt.resume();
    return;
  }
  const p = useSpotify.getState().preview;
  if (p.playingUri && !p.paused) await stopPreview().catch(() => undefined);
  await openUrl(watchUrl(videoId), uid);
}

/** Open YouTube's own search results (when there's no API key to show results in Djsheer). */
export async function openYouTubeSearch(query: string) {
  await openUrl(`https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`, `ytq:${query.trim()}`);
}

/** Pause the YouTube window if it's playing; resolves whether anything was paused. */
export async function pauseYouTube(): Promise<boolean> {
  const yt = bridge();
  if (!yt || !useYouTube.getState().playing) return false;
  return yt.pause().catch(() => false);
}

/** How a track's YouTube button should look. */
export function useYouTubeButton(uid: string): 'finding' | 'playing' | 'idle' {
  return useYouTube((s) => (s.finding === uid ? 'finding' : s.uid === uid && s.open && s.playing ? 'playing' : 'idle'));
}
