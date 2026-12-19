import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.geovoice.app",
  appName: "GeoVoice",
  webDir: "dist",
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
    LocalNotifications: {
      smallIcon: "ic_launcher",
      iconColor: "#0369A1",
    },
    CapacitorSQLite: {
      iosDatabaseLocation: "Library/CapacitorDatabase",
      androidIsEncryption: false,
    },
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
