import UIKit
import WebKit

enum VerificationError: Error {
    case configuration
    case wrongDevice
    case missingScript
    case missingBlock
    case missingTextInput
}

@main
final class Verification: UIResponder, UIApplicationDelegate, WKNavigationDelegate {
    var window: UIWindow?
    private var web: WKWebView!
    private var started = false
    private var step = "launch"
    private let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        do {
            guard UIDevice.current.userInterfaceIdiom == .pad else { throw VerificationError.wrongDevice }
            guard let scriptURL = Bundle.main.url(forResource: "scenario", withExtension: "js"),
                  let pageURL = ProcessInfo.processInfo.environment["KLAC_IPAD_URL"].flatMap(URL.init(string:))
            else { throw VerificationError.configuration }

            let configuration = WKWebViewConfiguration()
            let script = try String(contentsOf: scriptURL, encoding: .utf8)
            configuration.userContentController.addUserScript(
                WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            )
            web = WKWebView(frame: .zero, configuration: configuration)
            web.navigationDelegate = self

            let screen = UIWindow(frame: UIScreen.main.bounds)
            let viewController = UIViewController()
            viewController.view = web
            screen.rootViewController = viewController
            screen.makeKeyAndVisible()
            window = screen
            web.load(URLRequest(url: pageURL))
        } catch {
            report("failed \(step)")
        }
        return true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !started else { return }
        started = true
        Task { await verify() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        report("failed navigation")
    }

    private func call(_ source: String, arguments: [String: Any] = [:]) async throws -> Any? {
        try await web.callAsyncJavaScript(source, arguments: arguments, in: nil, contentWorld: .page)
    }

    private func verify() async {
        do {
            step = "login-credential"
            guard let token = ProcessInfo.processInfo.environment["KLAC_IPAD_TOKEN"] else {
                throw VerificationError.configuration
            }
            step = "login-script"
            guard let loaded = try await call("return typeof window.klacIPad?.login === 'function'") as? Bool,
                  loaded else { throw VerificationError.missingScript }
            step = "login-form"
            _ = try await call("return await window.klacIPad.login(token)", arguments: ["token": token])
            step = "prepare"
            guard let block = try await call("return await window.klacIPad.prepare()") as? String else {
                throw VerificationError.missingBlock
            }
            step = "compose"
            guard let responder = findTextResponder(web) ?? findTextResponder(web, focused: false),
                  let input = responder as? UITextInput
            else { throw VerificationError.missingTextInput }
            _ = responder.becomeFirstResponder()
            input.setMarkedText("ㄅ", selectedRange: NSRange(location: 1, length: 0))
            _ = try await call("return await window.klacIPad.marked()")
            report("marked \(block)")

            step = "remote"
            _ = try await call("return await window.klacIPad.agentArrived()")
            step = "commit-and-undo"
            input.setMarkedText("補充", selectedRange: NSRange(location: 2, length: 0))
            input.unmarkText()
            _ = try await call("return await window.klacIPad.committed()")
            report("passed")
        } catch {
            let failure = error as NSError
            let line = failure.userInfo["WKJavaScriptExceptionLineNumber"] as? Int ?? 0
            let code = failure.userInfo["WKJavaScriptExceptionMessage"] as? String ?? ""
            report("failed \(step) [\(failure.domain):\(failure.code), line \(line), \(knownFailure(code))]")
        }
    }

    private func knownFailure(_ message: String) -> String {
        let reasons = ["sign-in control", "sign-in submission", "document editor", "empty starting block",
                       "starting paragraphs", "native marked text events", "marked text caret",
                       "agent insertion in WebView", "caret changed during agent insertion",
                       "committed text and agent insertion", "committed text caret", "undo control",
                       "local undo preserving agent text"]
        return reasons.first(where: { message.contains($0) }) ?? "unclassified"
    }

    private func findTextResponder(_ view: UIView, focused: Bool = true) -> UIView? {
        if view is UITextInput && (!focused || view.isFirstResponder) { return view }
        for child in view.subviews {
            if let match = findTextResponder(child, focused: focused) { return match }
        }
        return nil
    }

    private func report(_ value: String) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? value.write(to: folder.appendingPathComponent("status"), atomically: true, encoding: .utf8)
    }
}
