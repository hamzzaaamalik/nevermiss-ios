import Foundation
import UIKit
import UniformTypeIdentifiers
import ReadiumShared
import ReadiumStreamer
import ReadiumLCP
import R2LCPClient

/// A locked book on this iPad. The file stays encrypted on disk.
struct NMLCPBook: Codable {
    var id: String
    var title: String
    var author: String
    var file: String
    var addedAt: Date

    var json: [String: Any] {
        ["id": id, "title": title, "author": author, "addedAt": NMLCPEngine.iso(addedAt)]
    }
}

/// Readium LCP for the NeverMiss plugin: one shared service, the books kept
/// in Application Support/NeverMissLCP, and the books unlocked this launch
/// (in memory only).
@MainActor
final class NMLCPEngine {
    static let shared = NMLCPEngine()

    private let assetRetriever: AssetRetriever
    private let lcpService: LCPService
    private let opener: PublicationOpener
    private let auth: NMLCPPassphraseRequest
    private var opened: [String: Publication] = [:]

    private init() {
        let httpClient = DefaultHTTPClient()
        let assetRetriever = AssetRetriever(httpClient: httpClient)
        let auth = NMLCPPassphraseRequest()
        let lcpService = LCPService(
            client: NMLCPClientAdapter(),
            licenseRepository: LCPKeychainLicenseRepository(),
            // This iPad only: each family iPad unlocks its own copy.
            passphraseRepository: LCPKeychainPassphraseRepository(synchronizable: false),
            assetRetriever: assetRetriever,
            httpClient: httpClient,
            deviceName: "NeverMiss \(UIDevice.current.model)",
            deviceId: NMLCPEngine.deviceId()
        )
        self.assetRetriever = assetRetriever
        self.auth = auth
        self.lcpService = lcpService
        self.opener = PublicationOpener(
            parser: DefaultPublicationParser(
                httpClient: httpClient,
                assetRetriever: assetRetriever,
                pdfFactory: DefaultPDFDocumentFactory()
            ),
            contentProtections: [lcpService.contentProtection(with: auth)]
        )
    }

    // MARK: Books on this iPad

    private var folder: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("NeverMissLCP", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }

    private var indexURL: URL { folder.appendingPathComponent("books.json") }

    func books() -> [NMLCPBook] {
        guard let data = try? Data(contentsOf: indexURL) else { return [] }
        return (try? JSONDecoder().decode([NMLCPBook].self, from: data)) ?? []
    }

    private func save(_ list: [NMLCPBook]) {
        if let data = try? JSONEncoder().encode(list) {
            try? data.write(to: indexURL, options: .atomic)
        }
    }

    // MARK: Adding a licence

    /// `progress` may be called off the main thread (Readium reports the
    /// download from its own queue), so it has to be @Sendable.
    func addLicense(at url: URL, progress: @escaping @Sendable (Double) -> Void) async -> [String: Any] {
        defer { try? FileManager.default.removeItem(at: url) }
        guard let data = try? Data(contentsOf: url), let document = try? LicenseDocument(data: data) else {
            return NMLCPEngine.fail(["reason": "not_license"])
        }
        let id = NMLCPEngine.safeId(document.id)
        let result = await lcpService.acquirePublication(from: .data(data), onProgress: { @Sendable step in
            switch step {
            case .indefinite:
                progress(-1)
            case let .percent(value):
                progress(Double(value))
            }
        })
        switch result {
        case let .failure(error):
            return NMLCPEngine.fail(NMLCPEngine.describe(error))

        case let .success(acquired):
            guard acquired.format.conformsTo(.epub) else {
                try? FileManager.default.removeItem(at: acquired.localURL.url)
                return NMLCPEngine.fail(["reason": "not_epub"])
            }
            let destination = folder.appendingPathComponent("\(id).epub")
            try? FileManager.default.removeItem(at: destination)
            do {
                try FileManager.default.moveItem(at: acquired.localURL.url, to: destination)
            } catch {
                return NMLCPEngine.fail(["reason": "storage", "message": error.localizedDescription])
            }
            opened[id] = nil

            // The title and author can be read without the passphrase.
            var title = (acquired.suggestedFilename as NSString).deletingPathExtension
            var author = ""
            if let fileURL = FileURL(url: destination),
               case let .success(asset) = await assetRetriever.retrieve(url: fileURL)
            {
                auth.reset()
                if case let .success(publication) = await opener.open(asset: asset, allowUserInteraction: false, credentials: nil, sender: nil) {
                    if let t = publication.metadata.title, !t.isEmpty { title = t }
                    author = publication.metadata.authors.map { $0.name }.joined(separator: ", ")
                }
            }

            var list = books().filter { $0.id != id }
            let book = NMLCPBook(id: id, title: title, author: author, file: destination.lastPathComponent, addedAt: Date())
            list.append(book)
            save(list)
            var out: [String: Any] = ["ok": true]
            out["book"] = book.json
            return out
        }
    }

    // MARK: Unlocking and reading

    func openBook(_ id: String, passphrase: String?) async -> [String: Any] {
        if let publication = opened[id] {
            return describe(publication, id: id)
        }
        guard let book = books().first(where: { $0.id == id }) else {
            return NMLCPEngine.fail(["reason": "missing"])
        }
        let path = folder.appendingPathComponent(book.file)
        guard FileManager.default.fileExists(atPath: path.path), let fileURL = FileURL(url: path) else {
            return NMLCPEngine.fail(["reason": "missing"])
        }
        guard case let .success(asset) = await assetRetriever.retrieve(url: fileURL) else {
            return NMLCPEngine.fail(["reason": "damaged"])
        }
        let typed: String? = (passphrase?.isEmpty == false) ? passphrase : nil
        auth.reset()
        switch await opener.open(asset: asset, allowUserInteraction: true, credentials: typed, sender: nil) {
        case let .failure(error):
            return NMLCPEngine.fail(["reason": "damaged", "message": String(describing: error)])

        case let .success(publication):
            if publication.isRestricted {
                if let error = publication.protectionError as? LCPError {
                    return NMLCPEngine.fail(NMLCPEngine.describe(error))
                }
                return NMLCPEngine.fail([
                    "reason": "passphrase",
                    "hint": auth.hint ?? "",
                    "wrong": typed != nil || auth.sawWrong,
                ])
            }
            opened[id] = publication
            return describe(publication, id: id)
        }
    }

    private func describe(_ publication: Publication, id: String) -> [String: Any] {
        var entries: [String] = []
        var seen = Set<String>()
        for link in publication.manifest.readingOrder + publication.manifest.resources + publication.manifest.links {
            if !seen.contains(link.href) {
                seen.insert(link.href)
                entries.append(link.href)
            }
        }
        var out: [String: Any] = [
            "ok": true,
            "id": id,
            "title": publication.metadata.title ?? "",
            "author": publication.metadata.authors.map { $0.name }.joined(separator: ", "),
            "entries": entries,
        ]
        if let end = publication.lcpLicense?.license.rights.end {
            out["rightsEnd"] = NMLCPEngine.iso(end)
        }
        return out
    }

    /// Nil when the book isn't unlocked. The bytes go straight to the web
    /// app; nothing decrypted is kept here or written to disk.
    func read(_ id: String, path: String, asText: Bool) async -> [String: Any]? {
        guard let publication = opened[id] else { return nil }
        let clean = path.hasPrefix("/") ? String(path.dropFirst()) : path
        var resource: Resource? = nil
        if let url = RelativeURL(string: clean) {
            resource = publication.get(url)
        }
        if resource == nil, let url = RelativeURL(path: clean) {
            resource = publication.get(url)
        }
        guard let resource else { return ["found": false] }
        switch await resource.read() {
        case let .failure(error):
            return ["found": false, "message": String(describing: error)]
        case let .success(data):
            if asText {
                return ["found": true, "text": String(data: data, encoding: .utf8) ?? String(decoding: data, as: UTF8.self)]
            }
            return ["found": true, "base64": data.base64EncodedString()]
        }
    }

    func close(_ id: String?) {
        if let id {
            opened[id] = nil
        } else {
            opened.removeAll()
        }
    }

    func remove(_ id: String) {
        opened[id] = nil
        var list = books()
        if let book = list.first(where: { $0.id == id }) {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(book.file))
        }
        list.removeAll { $0.id == id }
        save(list)
    }

    // MARK: Helpers
    //
    // Plain functions with no state, so `nonisolated`: NMLCPBook.json and the
    // plugin call them from outside the main actor.

    nonisolated static func describe(_ error: LCPError) -> [String: Any] {
        switch error {
        case .missingPassphrase:
            return ["reason": "passphrase"]
        case let .licenseStatus(status):
            switch status {
            case let .revoked(date, _):
                return ["reason": "revoked", "date": iso(date)]
            case let .expired(start, end):
                let notYet = start > Date()
                return ["reason": "expired", "date": iso(notYet ? start : end), "notYet": notYet]
            case let .returned(date):
                return ["reason": "returned", "date": iso(date)]
            case let .cancelled(date):
                return ["reason": "cancelled", "date": iso(date)]
            }
        case .network, .crlFetching:
            return ["reason": "network"]
        case .notALicenseDocument, .parsing:
            return ["reason": "not_license"]
        case .licenseIntegrity, .licenseProfileNotSupported:
            return ["reason": "integrity", "message": String(describing: error)]
        default:
            return ["reason": "other", "message": String(describing: error)]
        }
    }

    nonisolated static func fail(_ extra: [String: Any]) -> [String: Any] {
        var out: [String: Any] = ["ok": false]
        for (key, value) in extra { out[key] = value }
        return out
    }

    nonisolated static func iso(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    nonisolated static func safeId(_ raw: String) -> String {
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        let kept = String(raw.filter { allowed.contains($0) }.prefix(80))
        return kept.isEmpty ? UUID().uuidString : kept
    }

    /// The same id on every launch, so the licence server counts this iPad once.
    private static func deviceId() -> String {
        let key = "nm.lcp.deviceId"
        if let saved = UserDefaults.standard.string(forKey: key) { return saved }
        let made = UIDevice.current.identifierForVendor?.uuidString ?? UUID().uuidString
        UserDefaults.standard.set(made, forKey: key)
        return made
    }
}

/// Facade to EDRLab's private R2LCPClient library (its test build here).
final class NMLCPClientAdapter: ReadiumLCP.LCPClient {
    func createContext(jsonLicense: String, hashedPassphrase: LCPPassphraseHash, pemCrl: String) throws -> LCPClientContext {
        try R2LCPClient.createContext(jsonLicense: jsonLicense, hashedPassphrase: hashedPassphrase, pemCrl: pemCrl)
    }

    func decrypt(data: Data, using context: LCPClientContext) -> Data? {
        R2LCPClient.decrypt(data: data, using: context as! DRMContext)
    }

    func findOneValidPassphrase(jsonLicense: String, hashedPassphrases: [LCPPassphraseHash]) -> LCPPassphraseHash? {
        R2LCPClient.findOneValidPassphrase(jsonLicense: jsonLicense, hashedPassphrases: hashedPassphrases)
    }

    func getSupportedLCPProfileURIs() -> [String] {
        R2LCPClient.getSupportedLCPProfileURIs() ?? []
    }
}

/// Never asks on its own: the web app shows NeverMiss's passphrase screen and
/// sends what was typed. This only notes the hint and whether it was wrong.
@MainActor
final class NMLCPPassphraseRequest: LCPAuthenticating {
    var hint: String?
    var sawWrong = false

    func reset() {
        hint = nil
        sawWrong = false
    }

    func retrievePassphrase(
        for license: LCPAuthenticatedLicense,
        reason: LCPAuthenticationReason,
        allowUserInteraction: Bool,
        sender: Any?
    ) async -> String? {
        hint = license.hint
        if reason == .invalidPassphrase { sawWrong = true }
        return nil
    }
}

/// The Files picker for a licence file (.lcpl).
@MainActor
final class NMLCPPicker: NSObject, UIDocumentPickerDelegate {
    private let done: @MainActor (URL?) -> Void
    private var finished = false

    init(done: @escaping @MainActor (URL?) -> Void) {
        self.done = done
    }

    func present(from host: UIViewController) {
        var types: [UTType] = []
        if let lcpl = UTType("org.readium.lcpl") { types.append(lcpl) }
        if let byName = UTType(filenameExtension: "lcpl"), !types.contains(byName) { types.append(byName) }
        types.append(.json)
        let controller = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        controller.delegate = self
        controller.allowsMultipleSelection = false
        (host.presentedViewController ?? host).present(controller, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(urls.first)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(nil)
    }

    private func finish(_ url: URL?) {
        guard !finished else { return }
        finished = true
        done(url)
    }
}
