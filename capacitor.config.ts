import type {CapacitorConfig} from '@capacitor/cli';

/**
 * The native shell around the web app.
 *
 * The app loads the live site rather than the copy packaged in www/. Phone
 * sign-in is why: Firebase's reCAPTCHA check only runs on a web origin it
 * knows, and from the packaged copy's own origin (capacitor://localhost) it
 * fails with auth/internal-error. On f3boise.com sign-in, the stats server
 * and the map all behave as they do in a browser, and a web deploy reaches
 * the app without a new build. The packaged copy stays as what the shell is
 * built from. Going back to it means signing in through the native Firebase
 * SDK instead.
 */
const config: CapacitorConfig = {
  appId: 'com.matt.workouts',
  appName: 'F3 Boise',
  webDir: 'www',
  server: {
    url: 'https://f3boise.com',
  },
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
