import { lazy, Suspense } from 'react';
import type { SessionSource } from '~/types';

// Same test as `config.cloudEnabled`, written inline so the bundler folds it
// and the Firefox build, which has no Cloud, contains no Share code.
const ShareSession =
  import.meta.env.VITE_TARGET_BROWSER !== 'firefox'
    ? lazy(() =>
        import('./ShareSession').then((m) => ({ default: m.ShareSession })),
      )
    : 'share-disabled';

/** "Share" for an offline session, on Chromium only. */
export function ShareAction({
  look,
  sessionId,
  recordedAs,
}: {
  /** primary where one session is shown, secondary on each row of a list. */
  look: 'primary' | 'secondary';
  sessionId: string;
  recordedAs: SessionSource;
}) {
  if (ShareSession === 'share-disabled') return null;
  return (
    <Suspense fallback={null}>
      <ShareSession look={look} sessionId={sessionId} recordedAs={recordedAs} />
    </Suspense>
  );
}
