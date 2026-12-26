import type { CapacitorConfig } from "@capacitor/cli";

// Match the dark Juniper canvas and Android's native window colour.
const launchBackground = "#16201d";

const config: CapacitorConfig = {
  appId: "com.karma.app",
  appName: "Karma",
  webDir: "mobile-dist",
  android: {
    allowMixedContent: false,
    backgroundColor: launchBackground,
  },
  plugins: {
    KarmaApi: { origin: process.env.KARMA_API_ORIGIN },
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: launchBackground,
    },
  },
};

export default config;
