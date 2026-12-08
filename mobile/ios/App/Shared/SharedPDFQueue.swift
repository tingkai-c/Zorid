import Foundation

enum SharedPDFQueue {
    static let appGroup = "group.dev.klac.mobile"
    static let maximumSize = 32 * 1024 * 1024
    static let chunkSize = 512 * 1024

    struct Entry {
        let id: String
        let file: URL
        let size: Int
    }

    enum Failure: Error {
        case missingContainer
        case invalidPDF
        case invalidEntry
    }

    static func directory() throws -> URL {
        guard let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            throw Failure.missingContainer
        }
        return group.appendingPathComponent("SharedPDFs", isDirectory: true)
    }

    static func store(_ source: URL, suggestedName: String?) throws {
        let root = try directory()
        let files = FileManager.default
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        let id = UUID().uuidString.lowercased()
        let staging = root.appendingPathComponent(".\(id)", isDirectory: true)
        try files.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: staging) }

        let candidate = (suggestedName ?? source.lastPathComponent) as NSString
        let leaf = candidate.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        let stem = (leaf as NSString).pathExtension.lowercased() == "pdf"
            ? (leaf as NSString).deletingPathExtension : leaf
        let prohibited = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\"))
        let cleanStem = stem.unicodeScalars.filter { !prohibited.contains($0) }
        let safeStem = String(String.UnicodeScalarView(cleanStem))
        let shortStem = String(decoding: safeStem.utf8.prefix(180), as: UTF8.self)
        let name = shortStem.isEmpty || shortStem.hasPrefix(".") ? "Shared PDF.pdf" : "\(shortStem).pdf"
        let target = staging.appendingPathComponent(name, isDirectory: false)

        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        let header = try input.read(upToCount: 5) ?? Data()
        guard header == Data("%PDF-".utf8) else { throw Failure.invalidPDF }
        guard files.createFile(atPath: target.path, contents: header) else { throw Failure.invalidEntry }
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        try output.seekToEnd()
        var size = header.count
        while let bytes = try input.read(upToCount: chunkSize), !bytes.isEmpty {
            size += bytes.count
            guard size <= maximumSize else { throw Failure.invalidPDF }
            try output.write(contentsOf: bytes)
        }
        try output.close()
        try files.moveItem(at: staging, to: root.appendingPathComponent(id, isDirectory: true))
    }

    static func entries() throws -> [Entry] {
        let root = try directory()
        let children: [URL]
        do {
            children = try FileManager.default.contentsOfDirectory(
                at: root, includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles]
            )
        } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
            return []
        }
        return children.sorted {
            let first = (try? $0.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            let second = (try? $1.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            return first == second ? $0.lastPathComponent < $1.lastPathComponent : first < second
        }.compactMap { try? entry(in: $0) }
    }

    static func entryDirectory(for id: String) throws -> URL {
        guard UUID(uuidString: id)?.uuidString.lowercased() == id else { throw Failure.invalidEntry }
        return try directory().appendingPathComponent(id, isDirectory: true)
    }

    static func entry(in folder: URL) throws -> Entry {
        let id = folder.lastPathComponent
        guard UUID(uuidString: id) != nil else { throw Failure.invalidEntry }
        let children = try FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey], options: [.skipsHiddenFiles]
        )
        guard children.count == 1, let file = children.first else { throw Failure.invalidEntry }
        let metadata = try file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard metadata.isRegularFile == true, let size = metadata.fileSize,
              size > 0, size <= maximumSize else { throw Failure.invalidEntry }
        return Entry(id: id, file: file, size: size)
    }
}
