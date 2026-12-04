import { useEffect } from 'react';
import { getEngine } from './audio/engine';
import { useFrame } from './components/controls';
import { DeckPanel } from './components/Deck';
import { HelpDialog, SettingsDialog, Toast } from './components/Dialogs';
import { Library } from './components/Library';
import { Mixer } from './components/Mixer';
import { NextUp } from './components/NextUp';
import { cycleMode, PadStation, PAD_KEYS, padDown, padUp } from './components/PadStation';
import { PhaseLanes } from './components/PhaseLanes';
import { TopBar } from './components/TopBar';
import { clamp } from './lib/format';
import { cueDown, cueUp, initMixer, setXfader, tickAutomations, togglePlay, toggleSync } from './state/deckActions';
import { initLibrary, initSpotify } from './state/libraryActions';
import { initSampler } from './state/sampler';
import { initYouTube } from './youtube/player';
import { useMixer, useUi } from './state/stores';

const DECK_KEYS: Record<string, { deck: 0 | 1; act: 'cue' | 'play' | 'sync' }> = {
  t: { deck: 0, act: 'cue' },
  g: { deck: 0, act: 'play' },
  b: { deck: 0, act: 'sync' },
  y: { deck: 1, act: 'cue' },
  h: { deck: 1, act: 'play' },
  n: { deck: 1, act: 'sync' },
};

let booted = false;

function typingInto(t: EventTarget | null) {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t.closest('dialog')) return true;
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}

function useKeyboard() {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typingInto(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === '?') {
        useUi.setState({ helpOpen: true });
        return e.preventDefault();
      }
      if (e.repeat) {
        if (PAD_KEYS.includes(k) || k in DECK_KEYS) e.preventDefault();
        return;
      }
      const pad = PAD_KEYS.indexOf(k);
      if (pad >= 0) {
        padDown(pad, e.shiftKey);
        return e.preventDefault();
      }
      if (k === '`') {
        cycleMode(e.shiftKey ? -1 : 1);
        return e.preventDefault();
      }
      const dk = DECK_KEYS[k];
      if (dk) {
        e.preventDefault();
        void getEngine().resume();
        if (dk.act === 'cue') void cueDown(dk.deck);
        else if (dk.act === 'play') void togglePlay(dk.deck);
        else toggleSync(dk.deck);
        return;
      }
      if ((k === 'arrowleft' || k === 'arrowright') && !(e.target instanceof HTMLElement && e.target.getAttribute('role') === 'slider')) {
        const step = e.shiftKey ? 0.02 : 0.1;
        setXfader(clamp(useMixer.getState().xfader + (k === 'arrowleft' ? -step : step), -1, 1));
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const pad = PAD_KEYS.indexOf(k);
      if (pad >= 0) padUp(pad);
      const dk = DECK_KEYS[k];
      if (dk?.act === 'cue') cueUp(dk.deck);
    };
    // Release everything held if the window loses focus mid-press.
    const blur = () => {
      PAD_KEYS.forEach((_, i) => padUp(i));
      cueUp(0);
      cueUp(1);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);
}

export function App() {
  const settingsOpen = useUi((s) => s.settingsOpen);
  const helpOpen = useUi((s) => s.helpOpen);

  useEffect(() => {
    // Run once even under StrictMode's double effects: a Spotify login code can only be redeemed once.
    if (!booted) {
      booted = true;
      initMixer();
      void initLibrary();
      void initSpotify();
      void initSampler();
      initYouTube();
      // Browsers keep audio suspended until the first gesture.
      const wake = () => void getEngine().resume();
      window.addEventListener('pointerdown', wake, { once: true });
      window.addEventListener('keydown', wake, { once: true });
    }
    // A file dropped outside a drop zone would otherwise navigate away from the app.
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  useFrame(tickAutomations);
  useKeyboard();

  return (
    <div className="app">
      <TopBar />
      <PhaseLanes />
      <main className="stage">
        <DeckPanel id={0} />
        <Mixer />
        <DeckPanel id={1} />
      </main>
      <div className="bottom">
        <Library />
        <NextUp />
        <PadStation />
      </div>
      {settingsOpen && <SettingsDialog />}
      {helpOpen && <HelpDialog />}
      <Toast />
    </div>
  );
}
