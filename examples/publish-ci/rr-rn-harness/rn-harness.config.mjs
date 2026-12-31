import { androidEmulator, androidPlatform } from '@react-native-harness/platform-android'

export default {
  entryPoint: './index.js',
  appRegistryComponentName: 'RRSignalsHarness',
  defaultRunner: 'android',
  forwardClientLogs: true,
  testTimeout: 30000,
  bundleStartTimeout: 180000,
  runners: [
    androidPlatform({
      name: 'android',
      device: androidEmulator('Pixel_6_API_35', {
        apiLevel: 35,
        profile: 'pixel_6',
        diskSize: '6G',
        heapSize: '1G',
      }),
      bundleId: 'com.rrsignalsharness',
    }),
  ],
}
