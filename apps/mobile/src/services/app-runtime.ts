import { MobileRuntime } from '@/services/runtime';

/** One runtime shared by the UI and the Headless JS task in this JS context. */
export const mobileRuntime = new MobileRuntime();
