const MOBILE_QUERY = "(max-width: 760px)";

type ChangeListener = (this: MediaQueryList, event: MediaQueryListEvent) => void;

export function installDynamicMobileMatchMedia(initialMatches: boolean): {
  readonly setMatches: (matches: boolean) => void;
} {
  let matches = initialMatches;
  const listeners = new Set<ChangeListener>();
  const mediaQueryList = {
    get matches() {
      return matches;
    },
    media: MOBILE_QUERY,
    onchange: null,
    addEventListener(_type: string, listener: ChangeListener) {
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: ChangeListener) {
      listeners.delete(listener);
    },
    addListener(listener: ChangeListener) {
      listeners.add(listener);
    },
    removeListener(listener: ChangeListener) {
      listeners.delete(listener);
    },
    dispatchEvent() {
      return true;
    },
  } as unknown as MediaQueryList;

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => {
      if (query !== MOBILE_QUERY) throw new Error(`Unexpected media query: ${query}`);
      return mediaQueryList;
    },
  });

  return {
    setMatches(nextMatches) {
      if (matches === nextMatches) return;
      matches = nextMatches;
      const event = { matches, media: MOBILE_QUERY } as MediaQueryListEvent;
      for (const listener of listeners) listener.call(mediaQueryList, event);
    },
  };
}
