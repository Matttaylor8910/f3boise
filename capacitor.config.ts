import type {CapacitorConfig} from '@capacitor/cli';

/**
 * The native shell around the web app. The built site in www/ is packaged
 * into the app, so it opens without a network and updates with each release.
 */
const config: CapacitorConfig = {
  appId: 'com.matt.workouts',
  appName: 'F3 Boise',
  webDir: 'www',
  ios: {
    // the app draws under the status bar and home indicator itself
    contentInset: 'never',
    backgroundColor: '#0e1117',
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 600,
      backgroundColor: '#000000',
    },
  },
};

export default config;
