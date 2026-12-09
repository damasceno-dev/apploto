// Stamps the digest of the native build inputs (plugins/build-inputs.cjs) into the development build:
// Android manifest meta-data `lotero.build.inputs` and the iOS Info.plist key `LoteroBuildInputs`.
// The native proof runner reads it from the installed app, so a run records which inputs the
// build on the device came from, and the verifier refuses one built from other inputs.
const { AndroidConfig, withAndroidManifest, withInfoPlist } = require('expo/config-plugins');
const { buildInputsDigest } = require('./build-inputs.cjs');

module.exports = function withNativeBuildIdentity(config) {
  const digest = buildInputsDigest();
  const withAndroid = withAndroidManifest(config, (current) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(current.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      application,
      'lotero.build.inputs',
      digest,
    );
    return current;
  });
  return withInfoPlist(withAndroid, (current) => {
    current.modResults.LoteroBuildInputs = digest;
    return current;
  });
};
