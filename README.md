# Djsheer

A two-deck DJ mixing app with beat sync, a 4×4 performance pad station, Auto Mix and Spotify-aware track sorting. It runs in the browser or as a Windows or Mac desktop app.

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

## Build the Mac app

Mac apps can only be packaged on a Mac. With one, run:

```sh
npm run dist:mac
```

This writes a `.dmg` to `release/` that runs on both Apple silicon and Intel Macs. Without a Mac, GitHub builds it: open the repo's Actions tab, choose **Mac app**, click Run workflow, and download `Djsheer-mac` from the finished run.

The app isn't notarized by Apple, so macOS blocks it the first time. Try to open it once, then go to System Settings → Privacy & Security and click **Open Anyway**.

## Connect Spotify

1. Create an app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard) with the Web API and Web Playback SDK.
2. Add these redirect URIs: `http://127.0.0.1:5173/` for the browser version and `http://127.0.0.1:43117/` for the desktop app.
3. Open Settings in Djsheer, paste the app's Client ID and connect.

Spotify's rules don't allow its audio to be mixed, so Spotify tracks never go on the decks. Previews need Spotify Premium.

## Track names from YouTube downloads

Files with messy names, like `y2mate.com - Artist - Song (Official Video) [4K] [dQw4w9WgXcQ].mp3`, get their official title, artist and cover art automatically. Djsheer tidies the name, then looks it up in Spotify (when connected) or Apple's free iTunes search. Only the name is sent, never the audio. Recognised tracks show a **Recognised** tag; click it to undo. **Recognise names** in Local music runs it on the whole library, and the sparkle button on a row runs it on one track. You can turn it off in Settings.

## Auto Sync

**Beat sync** on each deck (`B` / `N`) locks that track to the other deck's timeline: its tempo is matched and its beats and bars line up. **Auto sync** in the middle of the mixer (or `M`) does the same in one press, picking the deck you're hearing as the leader. The deck you're hearing leads. The other deck's tempo is changed to match it, and its beats and bars are lined up, straight away if it's playing or the moment you press play. **Next up** suggests the best tracks to mix in next, from all your music, ranked by tempo, key and energy.

## YouTube

The **YouTube** tab in the library lists your YouTube downloads with their official names, BPM and key, and has its own YouTube search. With a YouTube API key the results show inside Djsheer; without one, Enter opens YouTube's search.


Tracks you only have on Spotify get a YouTube button. Without setup it opens YouTube's search for the track. With your own free YouTube Data API key (Settings has the steps) it goes straight to the best-matching video. In the desktop app YouTube opens in its own window, and starting a deck pauses it.

## Keyboard

Press `?` in the app for the full list of shortcuts.
