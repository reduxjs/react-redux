const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config')

// ALIAS=1 sends every `react-redux` import to `react-redux/signals`.
// NO_EXPORTS=1 turns package exports off.
const config = { resolver: {} }
if (process.env.ALIAS) {
  config.resolver.resolveRequest = (context, name, platform) =>
    context.resolveRequest(context, name === 'react-redux' ? 'react-redux/signals' : name, platform)
}
if (process.env.NO_EXPORTS) config.resolver.unstable_enablePackageExports = false

module.exports = mergeConfig(getDefaultConfig(__dirname), config)
