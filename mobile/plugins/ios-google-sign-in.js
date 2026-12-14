const { withPodfile } = require('expo/config-plugins');

module.exports = function withGoogleSignInPods(config) {
  return withPodfile(config, (mod) => {
    // AppCheckCore is an indirect Swift dependency of GoogleSignIn. CocoaPods needs
    // module maps for these Objective-C dependencies in Expo's static library build.
    const header = "target 'Lotero' do";
    const marker = '# Lotero Google Sign-In module maps';
    const source = mod.modResults.contents;
    if (!source.includes(header)) throw new Error('Lotero iOS target is missing.');
    if (!source.includes(marker))
      mod.modResults.contents = source.replace(
        header,
        [
          header,
          `  ${marker}`,
          "  pod 'GoogleUtilities', :modular_headers => true",
          "  pod 'RecaptchaInterop', :modular_headers => true",
        ].join('\n'),
      );
    return mod;
  });
};
