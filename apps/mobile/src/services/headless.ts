import { mobileRuntime } from '@/services/app-runtime';

let headlessPromise: Promise<void> | null = null;

async function runHeadless(): Promise<void> {
  // The same singleton is used if the user later opens the UI in this process.
  await mobileRuntime.init();
  // A Headless JS task can stay alive for the lifetime of the foreground
  // NectoService. Poll the native inboxes so queued shares/notifications are
  // still sent when the activity is not in the foreground.
  const timer = setInterval(() => {
    void mobileRuntime.drainPendingShares();
    void mobileRuntime.drainPendingNotifications();
  }, 2000);
  // Keep the task pending: HeadlessJsTaskService keeps its wake lock until the
  // returned promise settles. The process is still owned by NectoService.
  await new Promise<void>(() => {
    void timer;
  });
}

/** Registered as the NectoHeadless task from index.js. */
export function nectoHeadlessTask(): Promise<void> {
  if (!headlessPromise) headlessPromise = runHeadless();
  return headlessPromise;
}
