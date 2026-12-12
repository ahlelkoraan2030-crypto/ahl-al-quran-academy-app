import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.ahlelkoraan.academy',
  appName: 'أكاديمية أهل القرآن',
  webDir: 'www',
  backgroundColor: '#0b5d2e',
  android: { allowMixedContent: false },
  server: { androidScheme: 'https' }
};

export default config;
