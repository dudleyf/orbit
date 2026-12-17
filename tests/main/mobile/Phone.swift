import Foundation

struct Request: Codable, Sendable {
    let action: String
    var orbit: Int?
    var id: String?
    var session: String?
    var text: String?
    var generation: String?
}
struct ResultPage: Codable, Sendable {
    let status: String
    var session: String?
    var title: String?
    var folder: String?
    var messages: [String]?
    var roles: [String]?
    var blocked: String?
    var generation: String?
    var command: String?
    var code: String?
    var address: String?
}

enum PilotError: Error { case invalidAddress, oversized, missingResponse, inactive }

/// One stream per operation. A broken stream does not imply that a write failed.
actor Phone {
    let client: TailcatClient
    init(address: String, identity: Identity) throws {
        guard let addr = TailcatAddress(rawValue: address), !(try addr.parse().relayHosts.isEmpty) else { throw PilotError.invalidAddress }
        client = try TailcatClient(address: addr, identity: identity, derpMapURL: URL(string: "none"))
    }

    func send(_ request: Request, permitted: (@MainActor @Sendable () -> Bool)? = nil) async throws -> ResultPage {
        let data = try JSONEncoder().encode(request)
        guard data.count <= 8192 else { throw PilotError.oversized }
        if let permitted, !(await permitted()) { throw PilotError.inactive }
        try Task.checkCancellation()
        let stream = try await client.connect(port: 8642)
        do {
            if let permitted, !(await permitted()) { throw PilotError.inactive }
            try Task.checkCancellation()
            try await stream.send(data, timeout: .seconds(10))
            try await stream.closeWrite()
            var reply = Data()
            while true {
                let bytes = try await stream.receive(timeout: .seconds(10))
                if bytes.isEmpty { break }
                guard reply.count + bytes.count <= 65536 else { throw PilotError.oversized }
                reply.append(bytes)
            }
            await stream.close()
            guard !reply.isEmpty else { throw PilotError.missingResponse }
            return try JSONDecoder().decode(ResultPage.self, from: reply)
        } catch {
            await stream.close()
            throw error
        }
    }
}
