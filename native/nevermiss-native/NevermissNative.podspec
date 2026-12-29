# NeverMiss's own native code, added to the app by `npx cap sync ios`
# (Capacitor names the pod from the package name: nevermiss-native).
Pod::Spec.new do |s|
  s.name = 'NevermissNative'
  s.version = '1.0.0'
  s.summary = "NeverMiss's own native iOS code"
  s.license = { :type => 'Proprietary', :text => 'NeverMiss Family. All rights reserved.' }
  s.homepage = 'https://nevermiss.family'
  s.author = 'NeverMiss Family'
  s.source = { :git => 'https://nevermiss.family', :tag => s.version.to_s }
  # NevermissNative (rating prompt) and NevermissLCP (Build 53 LCP test
  # reader). The Swift package (Package.swift) builds only NevermissNative,
  # so Readium is built once, here.
  s.source_files = 'ios/Sources/**/*.swift'
  s.ios.deployment_target = '15.0'
  s.dependency 'Capacitor'
  s.dependency 'ReadiumShared', '~> 3.11.1'
  s.dependency 'ReadiumStreamer', '~> 3.11.1'
  s.dependency 'ReadiumLCP', '~> 3.11.1'
  # EDRLab's LCP library: the Podfile names which build (test for now).
  s.dependency 'R2LCPClient'
  s.swift_version = '5.9'
  s.frameworks = 'StoreKit', 'UniformTypeIdentifiers'
end
