import Capacitor
import UIKit
import WebKit

final class KlacBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PDFSharePlugin())
        guard let webView else { return }
        webView.allowsBackForwardNavigationGestures = true

        // Fixed-position Web controls must stay clear of iOS system gestures
        // and the status bar, including when Safari returns to the app.
        let container = UIView()
        container.backgroundColor = webView.backgroundColor ?? .systemBackground
        view = container
        webView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        let safeArea = container.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor),
            webView.topAnchor.constraint(equalTo: safeArea.topAnchor),
            webView.bottomAnchor.constraint(equalTo: safeArea.bottomAnchor)
        ])

        guard let bridge = bridge as? CapacitorBridge else { return }
        let origin = bridge.config.serverURL
        guard let host = origin.host, origin.path == "" || origin.path == "/",
              origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
              origin.scheme == "https" || (origin.scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return }
        let controller = webView.configuration.userContentController
        controller.removeScriptMessageHandler(forName: "bridge")
        controller.add(NativeAuthMessageHandler(delegate: bridge.webViewDelegationHandler, origin: origin), name: "bridge")
        bridge.registerPluginInstance(ZoridNativeAuthPlugin(origin: origin))
    }
}

@objc(PDFSharePlugin)
final class PDFSharePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PDFSharePlugin"
    let jsName = "PDFShare"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    override func load() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(refresh), name: UIApplication.didBecomeActiveNotification, object: nil
        )
    }

    @objc private func refresh() {
        notifyListeners("pdfShareReceived", data: nil)
    }

    @objc func pending(_ call: CAPPluginCall) {
        do {
            let files = try SharedPDFQueue.entries().map { entry -> [String: Any] in
                ["id": entry.id, "name": entry.file.lastPathComponent, "size": entry.size]
            }
            call.resolve(["files": files])
        } catch {
            call.reject("Could not list shared PDFs")
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let offset = call.getInt("offset"), offset >= 0 else {
            call.reject("Invalid PDF read")
            return
        }
        do {
            let entry = try SharedPDFQueue.entry(in: SharedPDFQueue.entryDirectory(for: id))
            guard offset < entry.size else { throw SharedPDFQueue.Failure.invalidEntry }
            let file = try FileHandle(forReadingFrom: entry.file)
            defer { try? file.close() }
            try file.seek(toOffset: UInt64(offset))
            let length = min(SharedPDFQueue.chunkSize, entry.size - offset)
            guard let bytes = try file.read(upToCount: length), bytes.count == length else {
                throw SharedPDFQueue.Failure.invalidEntry
            }
            call.resolve(["base64": bytes.base64EncodedString(), "done": offset + length == entry.size])
        } catch {
            call.reject("Could not read shared PDF")
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Missing PDF identifier")
            return
        }
        do {
            try FileManager.default.removeItem(at: SharedPDFQueue.entryDirectory(for: id))
            call.resolve()
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileNoSuchFileError {
            call.resolve()
        } catch {
            call.reject("Could not remove shared PDF")
        }
    }
}
