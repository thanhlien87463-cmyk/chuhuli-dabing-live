import Darwin
import Foundation

struct RecorderSnapshot: Codable, Equatable {
    enum Phase: String, Codable {
        case idle, starting, recording, saving, saved, incomplete
    }
    enum Platform: String, Codable {
        case douyin, kuaishou

        var title: String {
            switch self {
            case .douyin: return "抖音"
            case .kuaishou: return "快手"
            }
        }
    }

    let phase: Phase
    let active: Int
    let platform: Platform?
    let startedAt: Double?
}

struct PetStatus: Codable, Equatable {
    let ownerPID: Int32
    let updatedAt: Date
    let recorder: RecorderSnapshot

    static var directory: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Live Recording Pet", isDirectory: true)
    }

    static var file: URL {
        directory.appendingPathComponent("status.json")
    }

    static func read() -> PetStatus? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(PetStatus.self, from: data)
    }

    var connected: Bool {
        ownerPID > 1 && kill(ownerPID, 0) == 0
    }
}
