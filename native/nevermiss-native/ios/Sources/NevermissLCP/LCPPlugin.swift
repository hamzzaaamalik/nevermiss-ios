import Foundation
import Capacitor
import UIKit

/// NeverMiss's LCP test reader (Build 53). Opens books locked with Readium
/// LCP using EDRLab's *test* library, so only EDRLab's test books open; real
/// shop books need the production library EDRLab gives a certified app.
///
/// The web app keeps its own reader: this plugin only downloads the locked
/// book, checks the passphrase and the licence, and hands the web app the
/// book's files one at a time, decrypted in memory. Nothing decrypted is
/// written to disk, and the passphrase is kept (hashed) in the keychain by
/// Readium, never by the web app.
///
/// Only in the CocoaPods build (NevermissNative.podspec), not the Swift
/// package, so Readium is built once. Keep this the first `@objc(...)` in the
/// file: Capacitor reads the plugin class name from it.
@objc(NeverMissLCPPlugin)
public class NeverMissLCPPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NeverMissLCPPlugin"
    public let jsName = "NeverMissLCP"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addLicense", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeBook", returnType: CAPPluginReturnPromise),
    ]

    private var picker: NMLCPPicker?

    @objc func info(_ call: CAPPluginCall) {
        call.resolve(["available": true, "library": "test"])
    }

    @objc func list(_ call: CAPPluginCall) {
        Task { @MainActor in
            call.resolve(["books": NMLCPEngine.shared.books().map { $0.json }])
        }
    }

    /// Lets the grown-up pick a licence file (.lcpl) in Files, then downloads
    /// the locked book it points to. Progress comes as "lcpProgress" events.
    @objc func addLicense(_ call: CAPPluginCall) {
        Task { @MainActor [weak self] in
            guard let self, let host = self.bridge?.viewController else {
                call.reject("There's no screen to show Files on.")
                return
            }
            self.pickLicense(from: host, for: call)
        }
    }

    @MainActor
    private func pickLicense(from host: UIViewController, for call: CAPPluginCall) {
        let report = progressReporter()
        let sheet = NMLCPPicker { [weak self] url in
            self?.picker = nil
            guard let url else {
                call.resolve(["ok": false, "reason": "cancelled"])
                return
            }
            Task { @MainActor in
                call.resolve(await NMLCPEngine.shared.addLicense(at: url, progress: report))
            }
        }
        picker = sheet
        sheet.present(from: host)
    }

    /// Readium reports download progress from its own queue; Capacitor's
    /// events can be sent from any thread.
    private func progressReporter() -> @Sendable (Double) -> Void {
        return { [weak self] percent in
            self?.notifyListeners("lcpProgress", data: ["percent": percent])
        }
    }

    /// Unlocks a book: { id, passphrase? }. Answers { ok: true, entries } or
    /// { ok: false, reason: "passphrase" | "revoked" | "expired" | ... }.
    @objc func openBook(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Which book?")
            return
        }
        let passphrase = call.getString("passphrase")
        Task { @MainActor in
            call.resolve(await NMLCPEngine.shared.openBook(id, passphrase: passphrase))
        }
    }

    /// One file of an unlocked book: { id, path, as: "text" | "base64" }.
    @objc func readFile(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let path = call.getString("path") else {
            call.reject("Which file?")
            return
        }
        let asText = call.getString("as") != "base64"
        Task { @MainActor in
            guard let out = await NMLCPEngine.shared.read(id, path: path, asText: asText) else {
                call.reject("The book isn't open.", "NOT_OPEN")
                return
            }
            call.resolve(out)
        }
    }

    @objc func closeBook(_ call: CAPPluginCall) {
        let id = call.getString("id")
        Task { @MainActor in
            NMLCPEngine.shared.close(id)
            call.resolve()
        }
    }

    @objc func removeBook(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Which book?")
            return
        }
        Task { @MainActor in
            NMLCPEngine.shared.remove(id)
            call.resolve()
        }
    }
}
