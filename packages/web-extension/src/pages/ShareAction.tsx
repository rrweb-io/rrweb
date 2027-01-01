import { lazy, Suspense } from 'react';
import type { ShareSessionProps } from './ShareSession';

// Same test as `config.cloudEnabled`, written inline so the bundler folds it
// and the Firefox build, which has no Cloud, contains no Share code.
const ShareSession =
  import.meta.env.VITE_TARGET_BROWSER !== 'firefox'
    ? lazy(() =>
        import('./ShareSession').then((m) => ({ default: m.ShareSession })),
      )
    : 'share-disabled';

/** "Share" for an offline session, on Chromium only. */
export function ShareAction(props: ShareSessionProps) {
  if (ShareSession === 'share-disabled') return null;
  return (
    <Suspense fallback={null}>
      <ShareSession {...props} />
    </Suspense>
  );
}
