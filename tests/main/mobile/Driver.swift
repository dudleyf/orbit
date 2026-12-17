import Foundation

// The test drives the phone through its own local pipe, separate from the Mac.
@main struct Driver {
    static func write<T: Encodable>(_ value: T) throws {
        let data = try JSONEncoder().encode(value)
        try FileHandle.standardOutput.write(contentsOf: data + Data([10]))
    }
    static func main() async throws {
        let identity = try Identity.generate()
        try write(["key": identity.publicKey.rawValue])
        guard let address = readLine() else { return }
        let phone = try Phone(address: address, identity: identity)
        while let line = readLine() {
            if line == "path" {
                let path = try await phone.client.path()
                try write(["path": path.isDirect ? "direct" : path.relayRegionCode == nil ? "unknown" : "relay"])
                continue
            }
            let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
            do { try write(try await phone.send(request)) }
            catch PilotError.missingResponse { try write(["status": "unknown"]) }
        }
        await phone.client.close()
    }
}
