import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

export interface FloatingOptions {
  /** Minimum preferred height before flipping above the trigger. */
  preferredHeight?: number;
  /** Minimum panel width; defaults to trigger width. */
  minWidth?: number;
  /** Fixed panel width (e.g. DateField's 288px calendar). */
  fixedWidth?: number;
  /** Maximum panel width before clamping to viewport. */
  maxWidth?: number;
  /** Prefer right-aligning the panel to the trigger's right edge. */
  alignEnd?: boolean;
  /** Gap between trigger and panel in pixels. */
  gap?: number;
  /** Called when the trigger disappears (hidden ancestor) or route hash changes. */
  onDismiss?: () => void;
}

export interface FloatingState {
  style: CSSProperties;
  flipUp: boolean;
  maxHeight: number;
  ready: boolean;
}

const INITIAL: FloatingState = {
  style: { position: 'fixed', top: -9999, left: -9999, visibility: 'hidden' },
  flipUp: false,
  maxHeight: 280,
  ready: false,
};

/**
 * Computes viewport-clamped `position: fixed` coordinates for a portaled popover
 * anchored to `triggerRef`, automatically flipping upward when near the bottom
 * and tracking scroll/resize events (including modal-body inner scrolls).
 */
export function useFloatingPanel(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  options: FloatingOptions = {},
): FloatingState {
  const {
    preferredHeight = 280,
    minWidth = 0,
    fixedWidth,
    maxWidth,
    alignEnd = false,
    gap = 6,
    onDismiss,
  } = options;
  const [state, setState] = useState<FloatingState>(INITIAL);

  useLayoutEffect(() => {
    if (!open) {
      setState(INITIAL);
      return;
    }

    const dismiss = () => { onDismiss?.(); };

    const update = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        onDismiss?.();
        return;
      }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pad = 8;

      const spaceBelow = Math.max(0, vh - rect.bottom - gap - pad);
      const spaceAbove = Math.max(0, rect.top - gap - pad);
      const panelHeight = panelRef.current?.offsetHeight || preferredHeight;
      const needed = Math.min(preferredHeight, Math.max(140, panelHeight));
      const flipUp = spaceBelow < needed && spaceAbove > spaceBelow;
      const availableY = flipUp ? spaceAbove : spaceBelow;
      const maxHeight = Math.max(120, Math.min(preferredHeight, availableY));

      const targetWidth = fixedWidth
        ? Math.min(fixedWidth, vw - pad * 2)
        : Math.min(
          Math.max(rect.width, minWidth),
          maxWidth ? Math.min(maxWidth, vw - pad * 2) : vw - pad * 2,
        );
      const actualWidth = fixedWidth
        ? targetWidth
        : Math.max(targetWidth, Math.min(panelRef.current?.offsetWidth || targetWidth, vw - pad * 2));

      let left = alignEnd ? rect.right - actualWidth : rect.left;
      if (left + actualWidth > vw - pad) left = vw - pad - actualWidth;
      if (left < pad) left = pad;

      const style: CSSProperties = {
        position: 'fixed',
        left: Math.round(left),
        zIndex: 210,
        ...(fixedWidth
          ? { width: Math.round(targetWidth) }
          : {
            minWidth: Math.round(targetWidth),
            maxWidth: Math.round(maxWidth ? Math.min(maxWidth, vw - pad * 2) : Math.min(vw - pad * 2, Math.max(targetWidth + 140, 360))),
          }),
        ...(flipUp
          ? { bottom: Math.round(vh - rect.top + gap) }
          : { top: Math.round(rect.bottom + gap) }),
      };

      setState({ style, flipUp, maxHeight: Math.round(maxHeight), ready: true });
    };

    update();
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('hashchange', dismiss);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('hashchange', dismiss);
    };
  }, [open, triggerRef, panelRef, preferredHeight, minWidth, fixedWidth, maxWidth, alignEnd, gap, onDismiss]);

  return state;
}
