# Djsheer

A two-deck DJ mixing app with beat sync, a 4×4 performance pad station, Auto Mix and Spotify-aware track sorting. It runs in the browser or as a Windows desktop app.

The decks play your own audio files: Djsheer works out BPM, key and beatgrids on your computer. Spotify supplies your playlists, track matching, suggestions and saving sorted playlists; tracks you only have on Spotify can be played on YouTube.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npm install
npm run dev
```

Then open http://127.0.0.1:5173 in Chrome or Edge.

## Build the Windows app

```sh
npm run dist:win
```

This writes an installer and a portable `.exe` to `release/`. They aren't code-signed, so Windows SmartScreen asks you to confirm the first time (More info, then Run anyway).

## Connect Spotify

1. Create an app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard) with the Web API and Web Playback SDK.
2. Add these redirect URIs: `http://127.0.0.1:5173/` for the browser version and `http://127.0.0.1:43117/` for the desktop app.
3. Open Settings in Djsheer, paste the app's Client ID and connect.

Spotify's rules don't allow its audio to be mixed, so Spotify tracks never go on the decks. Previews need Spotify Premium.

## YouTube

Tracks you only have on Spotify get a YouTube button. Without setup it opens YouTube's search for the track. With your own free YouTube Data API key (Settings has the steps) it goes straight to the best-matching video. In the desktop app YouTube opens in its own window, and starting a deck pauses it.

## Keyboard

Press `?` in the app for the full list of shortcuts.
