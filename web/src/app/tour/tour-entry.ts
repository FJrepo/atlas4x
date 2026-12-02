export const FIRST_TOUR = 'atlas4x.firstTour.v1';

export function tourEntry(url: URL, read: (key: string) => string | null) {
  const demo = url.searchParams.has('demo');
  const destination = [...url.searchParams.keys()].some(
    (key) =>
      !['lang', 'demo', 'dev', 'opening', 'release'].includes(key) &&
      !/^(?:utm_|(?:fbclid|gclid|ref)$)/i.test(key),
  );
  if (destination) return { demo: false, open: false };
  if (demo) return { demo: true, open: true };
  if (url.searchParams.has('release')) return { demo: false, open: false };
  try {
    const decision = read(FIRST_TOUR);
    return {
      demo: false,
      open:
        decision !== 'dismissed' &&
        decision !== 'done' &&
        read('atlas4x.startHintDismissed') !== '1',
    };
  } catch {
    return { demo: false, open: true };
  }
}

export function takeTourEntry(window: Window) {
  const url = new URL(window.location.href);
  const entry = tourEntry(url, (key) => window.localStorage.getItem(key));
  // Consume the launch option before the atlas starts writing ordinary map URLs.
  if (url.searchParams.has('demo')) {
    url.searchParams.delete('demo');
    window.history.replaceState(window.history.state, '', url);
  }
  return entry;
}
