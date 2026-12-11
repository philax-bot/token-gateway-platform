import { useCallback, useLayoutEffect, useState } from 'react';

// Keep the selectable designs in sync with the pre-paint script in index.html.
export const UI_DESIGNS = ['azure', 'beacon', 'lexen', 'sidebar', 'next', 'classic'] as const;
export type UiDesign = typeof UI_DESIGNS[number];

const STORAGE_KEY = 'signal-atlas.ui';
// Keep the fallback in sync with the pre-paint script in index.html.
const DEFAULT_UI_DESIGN: UiDesign = 'beacon';
function isDesign(value: string | null | undefined): value is UiDesign {
  return UI_DESIGNS.some(design => design === value);
}

export function readUiDesign(): UiDesign {
  if (typeof window === 'undefined') return DEFAULT_UI_DESIGN;
  try {
    const requested = new URLSearchParams(window.location.search).get('ui');
    if (isDesign(requested)) return requested;
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isDesign(stored) ? stored : DEFAULT_UI_DESIGN;
  } catch {
    return DEFAULT_UI_DESIGN;
  }
}

export function usesV4Shell(mode: UiDesign) {
  return mode === 'azure' || mode === 'beacon' || mode === 'lexen';
}

// data-ui selects the visual theme and data-layout selects the shell geometry.
export function applyUiDesign(mode: UiDesign) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.ui = mode === 'sidebar' ? 'next' : mode;
  root.dataset.layout = usesV4Shell(mode) ? 'sidebar' : mode;
}

export function useUiDesign() {
  const [mode, setModeState] = useState<UiDesign>(readUiDesign);
  const setMode = useCallback((next: UiDesign) => {
    applyUiDesign(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private browsing can reject storage; the in-memory choice still applies.
    }
    setModeState(next);
  }, []);
  useLayoutEffect(() => { applyUiDesign(mode); }, [mode]);
  return [mode, setMode] as const;
}
