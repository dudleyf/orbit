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
    var images: [MobileAttachment]?
}

struct MobileAttachment: Codable, Sendable {
    let mediaType: String
    let name: String
    let data: Data

    var isInlineImage: Bool {
        ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(mediaType)
    }

    // These are the desktop attachment limits in src/shared/attachments.ts.
    static let countLimit = 10
    static let totalLimit = 10 * 1024 * 1024
    static let imageLimit = 5 * 1024 * 1024
    var sizeLimit: Int { isInlineImage ? Self.imageLimit : Self.totalLimit }
}

enum HomeDraftStatus: String, CaseIterable {
    case checkDelivery = "Check delivery"
    case draft = "Draft"
}

struct HomeCard: Codable, Identifiable, Sendable {
    let session: String
    let title: String
    let folder: String
    let section: String
    let detail: String
    let pinned: Bool
    let group: String?
    let parent: String?
    let parentTitle: String?
    let sideSession: Bool?
    let differentFolder: Bool?

    var id: Data { Data(session.utf8) }

    func matches(_ query: String, parentTitle: String?, draftStatus: HomeDraftStatus?) -> Bool {
        [title, folder, group ?? "", parentTitle ?? "", detail, section, draftStatus?.rawValue ?? "", pinned ? "Pinned" : ""]
            .contains { $0.localizedStandardContains(query) }
    }

    func folderLabel(relativeTo parentFolder: String?) -> String? {
        guard !folder.isEmpty else { return nil }
        return differentFolder == true || folder != parentFolder ? folder : nil
    }
}

struct HomeStack: Identifiable {
    let id: Data
    let primary: HomeCard?
    let children: [HomeCard]
    let section: String

    var needsYouSummary: String? {
        switch children.count(where: { $0.section == "Needs you" }) {
        case 0: nil
        case 1: "1 needs you"
        case let count: "\(count) need you"
        }
    }

    func childDraftStatuses(_ status: (HomeCard) -> HomeDraftStatus?) -> [HomeDraftStatus] {
        let present = Set(children.compactMap(status))
        return HomeDraftStatus.allCases.filter(present.contains)
    }
}

struct HomeProject: Codable, Equatable, Sendable {
    let id: String
    let label: String
}

struct HomeModel: Codable, Equatable, Sendable {
    let id: String
    let label: String
    let efforts: [String]
    let effort: String
}

struct HomePage {
    struct StartOptions: Equatable {
        let projects: [HomeProject]
        let models: [HomeModel]
        let permissions: String
        let revision: String
        let attachments: Bool
    }

    let cards: [HomeCard]
    let startOptions: StartOptions
    let more: Bool

    init(_ result: ResultPage) throws {
        guard result.status == "ok", let cards = result.cards, let projects = result.projects,
              let models = result.models, let permissions = result.permissions,
              let revision = result.revision else { throw PilotError.missingResponse }
        self.cards = cards
        self.startOptions = StartOptions(projects: projects, models: models, permissions: permissions,
                                         revision: revision, attachments: result.attachments == true)
        self.more = result.more == true
    }

    func stacks(query: String = "", draftStatus: (HomeCard) -> HomeDraftStatus? = { _ in nil }) -> [HomeStack] {
        let byID = Dictionary(cards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let matches = cards.compactMap { card -> (id: Data, card: HomeCard)? in
            let parentID = card.parent.map { Data($0.utf8) }
            let parentTitle = card.parentTitle ?? parentID.flatMap { byID[$0]?.title }
            guard query.isEmpty || card.matches(query, parentTitle: parentTitle, draftStatus: draftStatus(card)) else { return nil }
            return (parentID ?? card.id, card)
        }
        var families = Dictionary(grouping: matches, by: \.id)
        // The first visible member sets the lane. Off-page siblings keep
        // their family ID and show compact rows without a primary card.
        return matches.compactMap { member in
            guard let family = families.removeValue(forKey: member.id) else { return nil }
            let children = family.map(\.card).filter { $0.id != member.id }
            return HomeStack(id: member.id, primary: byID[member.id], children: children, section: member.card.section)
        }
    }
}

struct ResultPage: Codable, Sendable {
    let status: String
    var session: String?
    var title: String?
    var folder: String?
    var messages: [String]?
    var lastMessage: String?
    var roles: [String]?
    var details: [MessageDetail?]?
    var attachments: Bool?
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

struct MessageDetail: Codable, Sendable {
    let files: [String]?
    let images: Int?
    let markdown: [MarkdownBlock]?
}

// The wire tree comes from the same parser as the desktop thread. It contains no executable markup.
struct MarkdownBlock: Codable, Sendable {
    let t: String
    let c: [MarkdownBlock]?
    let v: String?
    let level: Int?
    let lang: String?
    let ordered: Bool?
    let start: Int?
    let items: [[MarkdownBlock]]?
    let head: [[MarkdownBlock]]?
    let rows: [[[MarkdownBlock]]]?
    let align: [String?]?
    let summary: [MarkdownBlock]?
    let open: Bool?
    let href: String?
    let alt: String?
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
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let data = try encoder.encode(request)
        let uploading = request.images?.isEmpty == false
        let timeout: Duration = uploading ? .seconds(90) : .seconds(10)
        guard data.count <= (uploading ? 14 * 1024 * 1024 : 8192) else { throw PilotError.oversized }
        if let permitted, !(await permitted()) { throw PilotError.inactive }
        try Task.checkCancellation()
        let stream = try await client.connect(port: 8642)
        do {
            if let permitted, !(await permitted()) { throw PilotError.inactive }
            try Task.checkCancellation()
            try await stream.send(data, timeout: timeout)
            try await stream.closeWrite(timeout: timeout)
            var reply = Data()
            while true {
                let bytes = try await stream.receive(timeout: timeout)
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
