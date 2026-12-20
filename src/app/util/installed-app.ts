import {Capacitor} from '@capacitor/core';

/**
 * Whether this is the app a man installed, as against the website in a
 * browser tab: the App Store build, or the site pinned to a home screen
 * (which opens on its own, with no browser around it).
 */
export function isInstalledApp(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  // iOS Safari says so on the navigator; everything else through the media
  // query
  const iosPinned =
      (navigator as Navigator & {standalone?: boolean}).standalone === true;
  return iosPinned ||
      !!window.matchMedia?.('(display-mode: standalone)').matches;
}
