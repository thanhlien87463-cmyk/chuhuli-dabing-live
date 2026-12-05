import Darwin
import Foundation

@main
struct ChromeBridge {
    static let extensionOrigin = "chrome-extension://\(RecorderIdentity.extensionID)/"
    static let maxPayload = 4096

    static func readBytes(_ count: Int, from input: FileHandle) throws -> Data? {
        var data = Data()
        while data.count < count {
            guard let part = try input.read(upToCount: count - data.count), !part.isEmpty else {
                return nil
            }
            data.append(part)
        }
        return data
    }

    static func main() {
        guard CommandLine.arguments.dropFirst().first == extensionOrigin else { return }
        let input = FileHandle.standardInput
        do {
            while let header = try readBytes(4, from: input) {
                let length = header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
                guard length > 0, length <= maxPayload,
                      let payload = try readBytes(Int(length), from: input) else { return }
                guard let snapshot = try? JSONDecoder().decode(RecorderSnapshot.self, from: payload),
                      (0...128).contains(snapshot.active) else { continue }

                let status = PetStatus(ownerPID: getpid(), updatedAt: Date(), recorder: snapshot)
                try FileManager.default.createDirectory(
                    at: PetStatus.directory,
                    withIntermediateDirectories: true,
                    attributes: [.posixPermissions: 0o700]
                )
                try JSONEncoder().encode(status).write(to: PetStatus.file, options: .atomic)
                try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: PetStatus.file.path)
            }
        } catch {
            let report = "桌宠状态写入失败 · \(error.localizedDescription)\n"
            try? FileHandle.standardError.write(contentsOf: Data(report.utf8))
        }
    }
}
