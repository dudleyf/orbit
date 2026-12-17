import Foundation

struct Request: Codable, Sendable {
    let action: String
    var id: String?
    var session: String?
    var text: String?
    var generation: String?
}
struct ResultPage: Codable, Sendable {
    let status: String
    var session: String?
    var title: String?
    var messages: [String]?
    var generation: String?
    var command: String?
    var code: String?
    var address: String?
}

enum PilotError: Error { case invalidAddress, oversized, missingResponse }

/// One stream per operation. A broken stream does not imply that a write failed.
actor Phone {
    let client: TailcatClient
    init(address: String, identity: Identity) throws {
        guard let addr = TailcatAddress(rawValue: address), try addr.parse().relayHosts.count == 1 else { throw PilotError.invalidAddress }
        client = try TailcatClient(address: addr, identity: identity, derpMapURL: URL(string: "none"))
    }

    func send(_ request: Request) async throws -> ResultPage {
        let data = try JSONEncoder().encode(request)
        guard data.count <= 8192 else { throw PilotError.oversized }
        let stream = try await client.connect(port: 8642)
        do {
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
