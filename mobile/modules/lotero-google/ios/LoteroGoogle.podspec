Pod::Spec.new do |s|
  s.name = 'LoteroGoogle'
  s.version = '1.0.0'
  s.summary = 'Native Google authorization for Lotero'
  s.homepage = 'https://developers.google.com/identity/sign-in/ios'
  s.license = { :type => 'UNLICENSED' }
  s.author = 'Lotero'
  s.platforms = { :ios => '16.4' }
  s.source = { :path => '.' }
  s.source_files = '**/*.swift'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'GoogleSignIn', '9.2.0'
end
