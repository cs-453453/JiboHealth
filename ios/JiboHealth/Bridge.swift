import CryptoKit
import Foundation
import Network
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
        guard status == errSecSuccess, let data = value as? Data else { throw BridgeError.storage(status) }
        return try JSONDecoder().decode(Connection.self, from: data)
    }

    static func save(_ connection: Connection, candidate: Bool = false) throws {
        let key = key(candidate: candidate)
        let data = try JSONEncoder().encode(connection)
        let values = [kSecValueData as String: data]
        let status = SecItemUpdate(key as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw BridgeError.storage(status) }
        var record = key
        record[kSecValueData as String] = data
        record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let added = SecItemAdd(record as CFDictionary, nil)
        guard added == errSecSuccess else { throw BridgeError.storage(added) }
    }

    static func clear(candidate: Bool = false) throws {
        let status = SecItemDelete(key(candidate: candidate) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw BridgeError.storage(status) }
    }
}

enum BridgeError: Error {
    case rejected(Int)
    case invalidResponse(String)
    case storage(OSStatus)
}

private enum PinnedJibo {
    static func post(host: String, pin: String, route: String, authorization: String, overview: String?) async throws -> Data {
        let queue = DispatchQueue(label: "org.jibo.healthoverview.pairing")
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
        sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, serverTrust, complete in
            let trust = sec_trust_copy_ref(serverTrust).takeRetainedValue()
            complete(matchesPin(pin, trust: trust))
        }, queue)
        let connection = NWConnection(host: NWEndpoint.Host(host), port: 17443,
                                      using: NWParameters(tls: tls, tcp: NWProtocolTCP.Options()))

        // Ask the skill to close the connection after its reply.
        var headers = "POST \(route) HTTP/1.1\r\nHost: \(host):17443\r\nConnection: close\r\n"
        headers += "Accept: application/json\r\nContent-Length: 0\r\nAuthorization: \(authorization)\r\n"
        if let overview { headers += "Jibo-Overview: \(overview)\r\n" }
        let request = Data((headers + "\r\n").utf8)

        let response: Data = try await withCheckedThrowingContinuation { continuation in
            // Connection handlers and the deadline all run on the same serial queue.
            var finished = false
            var received = Data()
            func finish(_ result: Result<Data, Error>) {
                guard !finished else { return }
                finished = true
                connection.stateUpdateHandler = nil
                connection.cancel()
                continuation.resume(with: result)
            }
            func receive() {
                connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, complete, error in
                    guard !finished else { return }
                    if let data { received.append(data) }
                    guard received.count <= 8192 else {
                        finish(.failure(BridgeError.invalidResponse("reply too large")))
                        return
                    }
                    if complete && !received.isEmpty { finish(.success(received)) }
                    else if let error { finish(.failure(error)) }
                    else if complete { finish(.failure(BridgeError.invalidResponse("empty reply"))) }
                    else { receive() }
                }
            }
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    connection.send(content: request, completion: .contentProcessed { error in
                        if let error { finish(.failure(error)) }
                        else if !finished { receive() }
                    })
                case .failed(let error), .waiting(let error): finish(.failure(error))
                default: break
                }
            }
            queue.asyncAfter(deadline: .now() + 12) { finish(.failure(URLError(.timedOut))) }
            connection.start(queue: queue)
        }

        return try responseBody(response)
    }

    private static func responseBody(_ response: Data) throws -> Data {
        let lineBreak = "\r\n"
        guard let separator = response.range(of: Data((lineBreak + lineBreak).utf8)),
              let headers = String(data: response[..<separator.lowerBound], encoding: .utf8) else {
            throw BridgeError.invalidResponse("missing HTTP headers")
        }
        let lines = headers.components(separatedBy: lineBreak)
        let statusLine = lines[0].split(separator: " ")
        guard statusLine.count >= 2, statusLine[0] == "HTTP/1.0" || statusLine[0] == "HTTP/1.1",
              let status = Int(statusLine[1]) else {
            throw BridgeError.invalidResponse("invalid HTTP status")
        }
        guard status == 200 else { throw BridgeError.rejected(status) }
        let body = response[separator.upperBound...]
        for line in lines.dropFirst() {
            let field = line.split(separator: ":", maxSplits: 1)
            if field.count == 2, field[0].lowercased() == "transfer-encoding" {
                guard field[1].trimmingCharacters(in: .whitespaces).lowercased() == "chunked" else {
                    throw BridgeError.invalidResponse("unsupported HTTP transfer encoding")
                }
                return try decodeChunks(body)
            }
        }
        guard body.count <= 2048 else { throw BridgeError.invalidResponse("reply body too large") }
        return Data(body)
    }

    private static func decodeChunks(_ body: Data.SubSequence) throws -> Data {
        let lineBreak = Data([13, 10])
        var remaining = body
        var output = Data()
        while let line = remaining.range(of: lineBreak) {
            let header = remaining[..<line.lowerBound]
            guard let size = String(bytes: header.prefix { $0 != 59 }, encoding: .ascii),
                  !size.isEmpty, size.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) }),
                  let count = Int(size, radix: 16), count <= 2048 - output.count else { break }
            remaining = remaining[line.upperBound...]
            if count == 0 {
                if remaining.starts(with: lineBreak) ||
                    remaining.range(of: Data([13, 10, 13, 10])) != nil { return output }
                break
            }
            guard remaining.count >= count + 2, remaining.dropFirst(count).starts(with: lineBreak) else { break }
            output.append(contentsOf: remaining.prefix(count))
            remaining = remaining.dropFirst(count + 2)
        }
        throw BridgeError.invalidResponse("invalid chunked reply")
    }

    private static func matchesPin(_ pin: String, trust: SecTrust) -> Bool {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else { return false }
        let fingerprint = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
            .map { String(format: "%02x", $0) }.joined()
        // The QR binds this exact private IP to a certificate. Trust only that certificate.
        return fingerprint == pin &&
            SecTrustSetPolicies(trust, SecPolicyCreateBasicX509()) == errSecSuccess &&
            SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess &&
            SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess &&
            SecTrustEvaluateWithError(trust, nil)
    }
}

enum Bridge {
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
        let response: Credential = try await post(origin: link.origin, pin: link.pin, route: "/v1/claim", authorization: "JiboPair " + link.code)
        guard response.token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw BridgeError.invalidResponse("invalid pairing token")
        }
        return Connection(pin: link.pin, origin: link.origin, token: response.token)
    }

    static func confirm(_ candidate: Connection) async throws {
        let response: Confirmation = try await post(origin: candidate.origin, pin: candidate.pin, route: "/v1/confirm",
            authorization: "Bearer " + candidate.token)
        guard response.linked else { throw BridgeError.invalidResponse("link was not confirmed") }
    }

    static func sync(_ overview: HealthOverview, using connection: Connection) async throws {
        let _: Receipt = try await post(origin: connection.origin, pin: connection.pin, route: "/v1/overview",
            authorization: "Bearer " + connection.token,
            overview: JSONEncoder().encode(overview).base64EncodedString())
    }

    private static func post<Output: Decodable>(
        origin: String, pin: String, route: String, authorization: String, overview: String? = nil
    ) async throws -> Output {
        guard let url = URLComponents(string: origin), url.scheme == "https",
              let host = url.host, isPrivateIPv4(host), url.port == 17443,
              url.user == nil, url.password == nil, url.path.isEmpty,
              url.query == nil, url.fragment == nil,
              authorization.range(of: #"\A(?:Bearer [a-f0-9]{64}|JiboPair [a-f0-9]{32})\z"#, options: .regularExpression) != nil
        else { throw BridgeError.invalidResponse("invalid saved pairing address or token") }
        let body = try await PinnedJibo.post(host: host, pin: pin, route: route, authorization: authorization,
                                             overview: overview)
        do { return try JSONDecoder().decode(Output.self, from: body) }
        catch is DecodingError { throw BridgeError.invalidResponse("invalid JSON reply") }
    }
}
