/** Chrome stops an idle MV3 service worker after about 30 s. */
export const KEEPALIVE_INTERVAL_MS = 25_000;

/**
 * Keep the service worker running until the returned function is called.
 * `ping` is any extension API call: it resets Chrome's idle timer.
 */
export function keepAlive(ping: () => Promise<unknown>): () => void {
  const interval = setInterval(
    () => void ping().catch(() => undefined),
    KEEPALIVE_INTERVAL_MS,
  );
  return () => clearInterval(interval);
}
