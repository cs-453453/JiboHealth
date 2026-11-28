import Foundation
import Security

struct PairingLink: Equatable {
    let origin: String
    let code: String

    init?(_ url: URL) {
        guard let link = URLComponents(url: url, resolvingAgainstBaseURL: false),
            link.scheme == "jibohealth", link.host == "pair",
            let items = link.queryItems,
            let origin = items.first(where: { $0.name == "origin" })?.value,
            let code = items.first(where: { $0.name == "code" })?.value,
            code.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
            var bridge = URLComponents(string: origin),
            bridge.scheme == "https", let host = bridge.host, !host.isEmpty,
            bridge.user == nil, bridge.password == nil, bridge.query == nil, bridge.fragment == nil,
            bridge.path.isEmpty || bridge.path == "/",
            bridge.port.map({ (1...65535).contains($0) }) ?? true
        else { return nil }
        bridge.path = ""
        guard let normalized = bridge.url?.absoluteString else { return nil }
        self.origin = normalized
        self.code = code
    }
}

struct Connection: Codable {
    let origin: String
    let token: String
}

enum ConnectionStore {
    private static func key(candidate: Bool) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.jibo.healthoverview.bridge",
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

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum Bridge {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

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
        let response: Credential = try await post(origin: link.origin, route: "/v1/claim", token: nil,
            value: Claim(code: link.code))
        guard response.token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw BridgeError.invalidResponse
        }
        return Connection(origin: link.origin, token: response.token)
    }

    static func confirm(_ candidate: Connection) async throws {
        let response: Confirmation = try await post(origin: candidate.origin, route: "/v1/confirm",
            token: candidate.token, value: [String: String]())
        guard response.linked else { throw BridgeError.invalidResponse }
    }

    static func sync(_ overview: HealthOverview, using connection: Connection) async throws {
        let _: Receipt = try await post(origin: connection.origin, route: "/v1/overview",
            token: connection.token, value: overview)
    }

    private static func post<Input: Encodable, Output: Decodable>(
        origin: String, route: String, token: String?, value: Input
    ) async throws -> Output {
        guard let url = URL(string: origin + route), url.scheme == "https" else { throw BridgeError.invalidResponse }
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
