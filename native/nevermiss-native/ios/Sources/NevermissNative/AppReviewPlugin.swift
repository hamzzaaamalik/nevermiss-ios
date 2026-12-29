import Foundation
import Capacitor
import StoreKit
import UIKit

/// Apple's own "Enjoying NeverMiss?" rating prompt (Rick's review
/// instructions v1.1, Build 53): asked on the grown-up's iPad after a
/// completed visit, at most every few months (the app decides when; Apple
/// also limits it to three times a year and never shows it in TestFlight).
/// No rewards, no forced prompts, no filtering by earlier answers.
@objc(NeverMissAppReviewPlugin)
public class NeverMissAppReviewPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NeverMissAppReviewPlugin"
    public let jsName = "NeverMissAppReview"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "requestReview", returnType: CAPPluginReturnPromise)
    ]

    @objc func requestReview(_ call: CAPPluginCall) {
        Task { @MainActor in
            let scene = UIApplication.shared.connectedScenes
                .first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene
            guard let scene else {
                call.resolve(["asked": false])
                return
            }
            // Apple's older prompt (SKStoreReviewController) is deprecated;
            // iOS 15 iPads simply aren't asked.
            guard #available(iOS 16.0, *) else {
                call.resolve(["asked": false])
                return
            }
            AppStore.requestReview(in: scene)
            call.resolve(["asked": true])
        }
    }
}
