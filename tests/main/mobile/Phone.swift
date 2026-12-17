import Foundation

struct Request: Codable, Sendable {
    let action: String
    var orbit: Int?
    var id: String?
    var session: String?
    var text: String?
    var generation: String?
    var offset: Int?
    var project: String?
    var model: String?
    var effort: String?
    var revision: String?
}

struct HomeCard: Codable, Identifiable, Sendable {
    let session: String
    let title: String
    let folder: String
    let section: String
    let detail: String
    let pinned: Bool
    let group: String?

    var id: Data { Data(session.utf8) }
}

struct HomeProject: Codable, Sendable {
    let id: String
    let label: String
}

struct HomeModel: Codable, Sendable {
    let id: String
    let label: String
    let efforts: [String]
    let effort: String
}

struct HomePage {
    let cards: [HomeCard]
    let projects: [HomeProject]
    let models: [HomeModel]
    let permissions: String
    let revision: String
    let more: Bool

    init(_ result: ResultPage) throws {
        guard result.status == "ok", let cards = result.cards, let projects = result.projects,
              let models = result.models, let permissions = result.permissions,
              let revision = result.revision else { throw PilotError.missingResponse }
        self.cards = cards
        self.projects = projects
        self.models = models
        self.permissions = permissions
        self.revision = revision
        self.more = result.more == true
    }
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
    var cards: [HomeCard]?
    var projects: [HomeProject]?
    var models: [HomeModel]?
    var permissions: String?
    var revision: String?
    var more: Bool?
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
                guard reply.count + bytes.count <= 65536 else { throw PilotError.missingResponse }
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
