import Capacitor
import Foundation
import Security
import UIKit
import WebKit

// Capacitor's native message handler also receives messages from child frames.
final class NativeAuthMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var delegate: WebViewDelegationHandler?
    private let origin: URL

    init(delegate: WebViewDelegationHandler, origin: URL) {
        self.delegate = delegate
        self.origin = origin
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let body = message.body as? [String: Any], body["pluginId"] as? String == "ZoridNativeAuth" {
            let frame = message.frameInfo
            let source = frame.securityOrigin
            let defaultPort = origin.scheme == "https" ? 443 : 80
            guard frame.isMainFrame,
                  source.protocol == origin.scheme, source.host == origin.host,
                  (source.port == 0 ? defaultPort : source.port) == (origin.port ?? defaultPort) else { return }
        }
        delegate?.userContentController(controller, didReceive: message)
    }
}

private final class RejectAuthRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

@objc(ZoridNativeAuthPlugin)
final class ZoridNativeAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ZoridNativeAuthPlugin"
    let jsName = "ZoridNativeAuth"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openVerification", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getJWT", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signOut", returnType: CAPPluginReturnPromise)
    ]

    private let origin: URL
    private let network: URLSession
    private let credentials = DispatchQueue(label: "dev.klac.mobile.auth")
    private var keychainItem: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "dev.klac.mobile.zorid-session",
            kSecAttrAccount as String: origin.absoluteString
        ]
    }

    init(origin: URL) {
        self.origin = origin
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 5
        config.timeoutIntervalForResource = 5
        network = URLSession(configuration: config, delegate: RejectAuthRedirects(), delegateQueue: nil)
        super.init()
    }

    deinit {
        network.invalidateAndCancel()
    }

    @objc func openVerification(_ call: CAPPluginCall) {
        guard let code = call.getString("userCode"),
              code.range(of: #"\A[A-Za-z0-9-]{1,64}\z"#, options: .regularExpression) != nil,
              var url = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            call.reject("Invalid device code", "invalid_code")
            return
        }
        url.path = "/device"
        url.queryItems = [URLQueryItem(name: "user_code", value: code)]
        guard let verification = url.url else {
            call.reject("Invalid verification URL", "invalid_code")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(verification, options: [:]) { opened in
                if opened { call.resolve() }
                else { call.reject("Could not open verification browser", "browser_error") }
            }
        }
    }

    @objc func saveSession(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), !token.isEmpty, token.utf8.count <= 4096,
              token.utf8.allSatisfy({ (33...126).contains($0) }) else {
            call.reject("Invalid device session", "invalid_session")
            return
        }
        credentials.async {
            let data = Data(token.utf8)
            let updated = SecItemUpdate(self.keychainItem as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            let status: OSStatus
            if updated == errSecItemNotFound {
                var attributes = self.keychainItem
                attributes[kSecValueData as String] = data
                attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                status = SecItemAdd(attributes as CFDictionary, nil)
            } else {
                status = updated
            }
            if status == errSecSuccess { call.resolve() }
            else { call.reject("Could not save device session", "secure_storage_unavailable") }
        }
    }

    @objc func getJWT(_ call: CAPPluginCall) {
        request(call, endpoint: "token", signOut: false)
    }

    @objc func signOut(_ call: CAPPluginCall) {
        request(call, endpoint: "sign-out", signOut: true)
    }

    private func storedSession() throws -> String? {
        var query = keychainItem
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
              let token = String(data: data, encoding: .utf8) else { throw CredentialError.unavailable }
        return token
    }

    private enum CredentialError: Error { case unavailable }

    private func request(_ call: CAPPluginCall, endpoint: String, signOut: Bool) {
        credentials.async {
            do {
                guard let token = try self.storedSession() else {
                    if signOut { call.resolve() }
                    else { call.resolve(["token": ""]) }
                    return
                }
                var request = URLRequest(url: self.origin.appendingPathComponent("api/auth/" + endpoint))
                request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
                let originHeader = self.origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                request.setValue(originHeader, forHTTPHeaderField: "Origin")
                if signOut {
                    request.httpMethod = "POST"
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    request.httpBody = Data("{}".utf8)
                }
                self.network.dataTask(with: request) { data, response, error in
                    guard error == nil, let response = response as? HTTPURLResponse else {
                        call.reject("Could not reach authentication server", "network_error")
                        return
                    }
                    let expired = [401, 403].contains(response.statusCode)
                    guard expired || (200..<300).contains(response.statusCode) else {
                        call.reject("Authentication server rejected request", "auth_error")
                        return
                    }
                    self.credentials.async {
                        do {
                            guard try self.storedSession() == token else {
                                call.reject("Device session changed", "signed_out")
                                return
                            }
                            if signOut || expired {
                                let status = SecItemDelete(self.keychainItem as CFDictionary)
                                guard status == errSecSuccess || status == errSecItemNotFound else {
                                    throw CredentialError.unavailable
                                }
                                if signOut { call.resolve() }
                                else { call.resolve(["token": ""]) }
                            } else if let data,
                                      let body = try? JSONDecoder().decode(TokenResponse.self, from: data),
                                      !body.token.isEmpty {
                                call.resolve(["token": body.token])
                            } else {
                                call.reject("Authentication server returned an invalid token", "auth_error")
                            }
                        } catch {
                            call.reject("Could not update device session", "secure_storage_unavailable")
                        }
                    }
                }.resume()
            } catch {
                call.reject("Could not read device session", "secure_storage_unavailable")
            }
        }
    }

    private struct TokenResponse: Decodable { let token: String }
}
