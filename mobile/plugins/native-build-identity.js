// Stamps the digest of the native build inputs (plugins/build-inputs.cjs) into the development build:
// Android manifest meta-data `lotero.build.inputs` and the iOS Info.plist key `LoteroBuildInputs`.
// The native proof runner reads it from the installed app, so a run records which inputs the
// build on the device came from, and the verifier refuses one built from other inputs. A release
// proof build (N08) also carries `LOTO_PROOF_SOURCE`, the digest of the JavaScript source it was
// bundled from (`lotero.proof.source` / `LoteroProofSource`), so an older binary cannot stand in
// for the final source.
const { AndroidConfig, withAndroidManifest, withInfoPlist } = require('expo/config-plugins');
const { buildInputsDigest } = require('./build-inputs.cjs');

module.exports = function withNativeBuildIdentity(config) {
  const digest = buildInputsDigest();
  const proofSource = /^[a-f0-9]{64}$/.test(process.env.LOTO_PROOF_SOURCE ?? '')
    ? process.env.LOTO_PROOF_SOURCE
    : null;
  const withAndroid = withAndroidManifest(config, (current) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(current.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      application,
      'lotero.build.inputs',
      digest,
    );
    if (proofSource)
      AndroidConfig.Manifest.addMetaDataItemToMainApplication(
        application,
        'lotero.proof.source',
        proofSource,
      );
    return current;
  });
  return withInfoPlist(withAndroid, (current) => {
    current.modResults.LoteroBuildInputs = digest;
    if (proofSource) current.modResults.LoteroProofSource = proofSource;
    return current;
  });
};
