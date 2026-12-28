export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const g = globalThis as typeof globalThis & {
    __digantCelesTrakSchedulerStarted?: boolean;
  };
  if (g.__digantCelesTrakSchedulerStarted) return;
  g.__digantCelesTrakSchedulerStarted = true;

  const { updateCelesTrakTle } = await import(
    "./scripts/update-celestrak-tle.mjs"
  );

  const runCheck = () => {
    updateCelesTrakTle({ force: false }).catch((err: unknown) => {
      console.warn(
        "[celestrak-scheduler] Update failed (keeping existing active.txt):",
        err instanceof Error ? err.message : String(err)
      );
    });
  };

  runCheck();
  const timer = setInterval(runCheck, 24 * 60 * 60 * 1000);
  if (typeof timer.unref === "function") timer.unref();
}
