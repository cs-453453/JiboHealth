import CryptoKit
import Foundation
import Security

private func isPrivateIPv4(_ host: String) -> Bool {
    let pieces = host.split(separator: ".", omittingEmptySubsequences: false)
    let values = pieces.compactMap { UInt8($0) }
    guard pieces.count == 4, values.count == 4, values.map({ String($0) }).joined(separator: ".") == host else {
        return false
    }
    return values[0] == 10 || (values[0] == 192 && values[1] == 168) ||
        (values[0] == 172 && (16...31).contains(values[1]))
}

struct PairingLink: Equatable {
    let pin: String
    let origin: String
    let code: String

    init?(_ url: URL) {
        guard let link = URLComponents(url: url, resolvingAgainstBaseURL: false),
            link.scheme == "jibohealth", link.host == "pair",
            let items = link.queryItems,
            let origin = items.first(where: { $0.name == "origin" })?.value,
            let pin = items.first(where: { $0.name == "pin" })?.value,
            pin.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
            let code = items.first(where: { $0.name == "code" })?.value,
            code.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
            var bridge = URLComponents(string: origin),
            bridge.scheme == "https", let host = bridge.host, isPrivateIPv4(host),
            bridge.user == nil, bridge.password == nil, bridge.query == nil, bridge.fragment == nil,
            bridge.path.isEmpty || bridge.path == "/",
            bridge.port == 17443
        else { return nil }
        bridge.path = ""
        guard let normalized = bridge.url?.absoluteString else { return nil }
        self.pin = pin
        self.origin = normalized
        self.code = code
    }
}

struct Connection: Codable {
    let pin: String
    let origin: String
    let token: String
}

enum ConnectionStore {
    private static func key(candidate: Bool) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.jibo.healthoverview.direct",
            kSecAttrAccount as String: candidate ? "candidate" : "phone"
        ]
    }

    static func load(candidate: Bool = false) throws -> Connection? {
        var query = key(candidate: candidate)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else { throw BridgeError.storage }
        return try JSONDecoder().decode(Connection.self, from: data)
    }

    static func save(_ connection: Connection, candidate: Bool = false) throws {
        let key = key(candidate: candidate)
        let data = try JSONEncoder().encode(connection)
        let values = [kSecValueData as String: data]
        let status = SecItemUpdate(key as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw BridgeError.storage }
        var record = key
        record[kSecValueData as String] = data
        record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(record as CFDictionary, nil) == errSecSuccess else { throw BridgeError.storage }
    }

    static func clear(candidate: Bool = false) throws {
        let status = SecItemDelete(key(candidate: candidate) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw BridgeError.storage }
    }
}

enum BridgeError: Error {
    case rejected(Int)
    case invalidResponse
    case storage
}

private final class PinnedJibo: NSObject, URLSessionTaskDelegate {
    let host: String
    let pin: String

    init(host: String, pin: String) {
        self.host = host
        self.pin = pin
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, space.host == host,
              let trust = space.serverTrust, let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let fingerprint = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
            .map { String(format: "%02x", $0) }.joined()
        guard fingerprint == pin else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum Bridge {
    private static func makeSession(host: String, pin: String) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: PinnedJibo(host: host, pin: pin), delegateQueue: nil)
    }

    struct Claim: Encodable {
        let code: String
        let provider = "apple-health"
    }

    struct Credential: Decodable {
        let token: String
    }

    struct Confirmation: Decodable {
        let linked: Bool
    }

    struct Receipt: Decodable {
        let syncedAt: Int64
    }

    static func claim(_ link: PairingLink) async throws -> Connection {
        let response: Credential = try await post(origin: link.origin, pin: link.pin, route: "/v1/claim", token: nil,
            value: Claim(code: link.code))
        guard response.token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw BridgeError.invalidResponse
        }
        return Connection(pin: link.pin, origin: link.origin, token: response.token)
    }

    static func confirm(_ candidate: Connection) async throws {
        let response: Confirmation = try await post(origin: candidate.origin, pin: candidate.pin, route: "/v1/confirm",
            token: candidate.token, value: [String: String]())
        guard response.linked else { throw BridgeError.invalidResponse }
    }

    static func sync(_ overview: HealthOverview, using connection: Connection) async throws {
        let _: Receipt = try await post(origin: connection.origin, pin: connection.pin, route: "/v1/overview",
            token: connection.token, value: overview)
    }

    private static func post<Input: Encodable, Output: Decodable>(
        origin: String, pin: String, route: String, token: String?, value: Input
    ) async throws -> Output {
        guard let url = URL(string: origin + route), url.scheme == "https", let host = url.host, isPrivateIPv4(host) else { throw BridgeError.invalidResponse }
        let session = makeSession(host: host, pin: pin)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONEncoder().encode(value)
        let (stream, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw BridgeError.invalidResponse }
        guard http.statusCode == 200 else { throw BridgeError.rejected(http.statusCode) }
        var body = Data()
        for try await byte in stream {
            guard body.count < 2048 else { throw BridgeError.invalidResponse }
            body.append(byte)
        }
        return try JSONDecoder().decode(Output.self, from: body)
    }
}
