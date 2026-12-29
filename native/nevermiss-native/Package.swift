// swift-tools-version: 5.9
import PackageDescription

// NeverMiss's own native code. The app links its plugins both ways
// (CocoaPods and Capacitor's CapApp-SPM package), like the calendar plugin.
let package = Package(
    name: "NevermissNative",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "NevermissNative",
            targets: ["NevermissNative"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
    ],
    targets: [
        .target(
            name: "NevermissNative",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/NevermissNative")
    ]
)
