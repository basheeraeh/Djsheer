// Spotify Authorization Code flow with PKCE — runs entirely in the browser, no client secret.

const SCOPES = [
  'user-read-private',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
  'user-library-read',
  'streaming',
  'user-read-playback-state',
  'user-modify-playback-state',
];

const LS_CLIENT = 'djsheer.spotifyClientId';
const LS_TOKENS = 'djsheer.spotifyTokens';
const SS_VERIFIER = 'djsheer.pkceVerifier';
const SS_STATE = 'djsheer.pkceState';

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

export function redirectUri(): string {
  return `${location.origin}/`;
}

export function getClientId(): string {
  return localStorage.getItem(LS_CLIENT) || (import.meta.env.VITE_SPOTIFY_CLIENT_ID as string | undefined) || '';
}

export function setClientId(id: string) {
  localStorage.setItem(LS_CLIENT, id.trim());
}

function readTokens(): Tokens | null {
  try {
    return JSON.parse(localStorage.getItem(LS_TOKENS) || 'null');
  } catch {
    return null;
  }
}

function saveTokens(t: { access_token: string; refresh_token?: string; expires_in: number }) {
  const prev = readTokens();
  const tokens: Tokens = {
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? prev?.refresh_token ?? '',
    expires_at: Date.now() + t.expires_in * 1000,
  };
  localStorage.setItem(LS_TOKENS, JSON.stringify(tokens));
}

export function isLoggedIn(): boolean {
  return !!readTokens()?.refresh_token;
}

export function logout() {
  localStorage.removeItem(LS_TOKENS);
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function randomString(len: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const v = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(v, (x) => chars[x % chars.length]).join('');
}

export async function beginLogin() {
  const clientId = getClientId();
  if (!clientId) throw new Error('Add your Spotify Client ID in Settings first.');
  const verifier = randomString(64);
  const state = randomString(16);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(SS_VERIFIER, verifier);
  sessionStorage.setItem(SS_STATE, state);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: SCOPES.join(' '),
    code_challenge_method: 'S256',
    code_challenge: b64url(new Uint8Array(digest)),
    redirect_uri: redirectUri(),
    state,
  });
  location.assign(`https://accounts.spotify.com/authorize?${params}`);
}

/** If the page was opened by Spotify's redirect, finish the login. Returns an error message on failure. */
export async function completeLoginFromRedirect(): Promise<string | null> {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  if (!code && !error) return null;
  const state = url.searchParams.get('state');
  history.replaceState(null, '', url.pathname);
  if (error) return error === 'access_denied' ? 'Spotify access was declined.' : `Spotify sign-in failed: ${error}`;
  if (state !== sessionStorage.getItem(SS_STATE)) return 'Spotify sign-in was interrupted. Try connecting again.';
  const verifier = sessionStorage.getItem(SS_VERIFIER) || '';
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: redirectUri(),
      client_id: getClientId(),
      code_verifier: verifier,
    }),
  });
  sessionStorage.removeItem(SS_VERIFIER);
  sessionStorage.removeItem(SS_STATE);
  if (!res.ok) return `Spotify sign-in failed (${res.status}). Check the Client ID and redirect URI in Settings.`;
  saveTokens(await res.json());
  return null;
}

let refreshing: Promise<string> | null = null;

export async function getAccessToken(forceRefresh = false): Promise<string> {
  const t = readTokens();
  if (!t) throw new Error('Not connected to Spotify');
  if (!forceRefresh && t.expires_at - Date.now() > 60_000) return t.access_token;
  refreshing ??= (async () => {
    try {
      const res = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: getClientId() }),
      });
      if (!res.ok) {
        logout();
        throw new Error('Spotify session expired. Connect again.');
      }
      saveTokens(await res.json());
      return readTokens()!.access_token;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}
