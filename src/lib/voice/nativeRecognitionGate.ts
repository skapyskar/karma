/** Serialize native recognizer cancellation across consecutive UI turns. */
export function createNativeRecognitionGate() {
  let cleanup: Promise<void> = Promise.resolve();

  return {
    createTurn() {
      let cancelled = false;
      let started = false;
      let settled = false;

      return {
        async start<T>(listen: () => Promise<T>): Promise<T | undefined> {
          await cleanup;
          if (cancelled || started) return undefined;

          started = true;

          try {
            return await listen();
          } finally {
            settled = true;
          }
        },

        cancel(stop: () => Promise<void>) {
          if (cancelled) return;
          cancelled = true;

          // Native recognition already cleans itself up on settlement.
          if (!started || settled) return;

          // A subsequent turn must wait until this cancellation finishes.
          cleanup = cleanup.then(stop).catch(() => {});
        },
      };
    },
  };
}
