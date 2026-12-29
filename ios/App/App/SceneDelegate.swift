import UIKit
import Capacitor

/// iOS 27 stops apps that still start the pre-iOS 13 way (no scenes): Build 52
/// crashed at launch on iOS 27.2.1 in
/// _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption.
///
/// Info.plist names this class and the Main storyboard for the one window, so
/// iOS builds the window and its CAPBridgeViewController exactly as before.
/// This class only passes scene events on to Capacitor (links and
/// "Open in" files arrive here now, not in the AppDelegate).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard scene is UIWindowScene else { return }
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        // Back from another app (a calendar link, for one), the web view
        // could keep the size it had in another orientation and draw the
        // app on half the screen until the iPad was rotated (Rick's
        // Build 36 #10). Fit it to the screen again.
        if let bridge = window?.rootViewController as? CAPBridgeViewController, let webView = bridge.webView {
            webView.frame = bridge.view.bounds
            webView.setNeedsLayout()
            webView.layoutIfNeeded()
        }
    }
}
