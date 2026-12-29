import Foundation
import CryptoKit
import Darwin

/// Original cleanup custody. No token, cloud request or task journal is
/// stored here. Opening this store never starts cleanup or interrupts a task.
final class GuguIOSOwnerRetirementStore {
    struct Target: Codable, Equatable {
        let ownerId: String?
        let accessSHA256: String?

        init(ownerId: String?, accessToken: String?) throws {
            guard (ownerId == nil && accessToken == nil) ||
                    (ownerId.flatMap(UUID.init(uuidString:)) != nil && accessToken?.isEmpty == false) else {
                throw GuguIOSOwnerRetirementStore.failure()
            }
            self.ownerId = ownerId
            accessSHA256 = accessToken.map(GuguIOSOwnerRetirementStore.digest)
        }

        func matches(_ stored: GuguIOSStoredSession?) -> Bool {
            ownerId == stored?.ownerId && accessSHA256 == stored.map { GuguIOSOwnerRetirementStore.digest($0.accessToken) }
        }
    }

    struct Original: Codable, Equatable {
        let binding: GuguIOSHostBinding
        let sessionId: String
        let accessSHA256: String
    }

    struct SignOutPreparation: Codable, Equatable {
        let id: String
        let original: Original
    }

    struct Record: Codable, Equatable {
        let version: Int
        let id: String
        var target: Target
        var captureComplete: Bool
        var original: Original?
        var cleanupComplete: Bool
        // Missing in older records means credential-write retirement.
        var publicationOnly: Bool?
        var isPublicationOnly: Bool { publicationOnly == true }
        // nil is the original verified cleanup contract, including closure.
        var localStopComplete: Bool?
    }

    private let path: URL
    private let deferredDirectory: URL
    private let lock = NSRecursiveLock()

    init(directory: URL, deferredDirectory: URL? = nil) {
        path = directory.appendingPathComponent("owner-retirement.json")
        self.deferredDirectory = deferredDirectory ?? directory
    }

    func snapshot() throws -> Record? { try transaction { try read() } }

    /// Save intent before any fallible read of the old credential envelope.
    func begin(target: Target, publicationOnly: Bool = false) throws -> Record {
        try transaction {
            if var prior = try read() {
                // A refresh/write must finish a pending ordinary stop first. It
                // cannot silently turn that stop into a permanent push close.
                guard prior.localStopComplete == nil, prior.isPublicationOnly == publicationOnly else { throw Self.failure() }
                // A new explicit storage intent may change the eventual write,
                // while retaining the same old cleanup custody and transaction.
                // Outstanding permits compare the exact target before mutation.
                if prior.target != target { prior.target = target; try write(prior) }
                return prior
            }
            let value = Record(version: 1, id: UUID().uuidString.lowercased(), target: target,
                               captureComplete: false, original: nil, cleanupComplete: false,
                               publicationOnly: publicationOnly ? true : nil)
            try write(value)
            return value
        }
    }

    func capture(id: String, original: Original?) throws -> Record {
        try transaction {
            guard var value = try read(), value.id == id else { throw Self.failure() }
            if value.captureComplete {
                guard value.original == original else { throw Self.failure() }
            } else {
                value.captureComplete = true; value.original = original
                try write(value)
            }
            return value
        }
    }

    func markCleanupComplete(id: String) throws {
        try transaction {
            guard var value = try read(), value.id == id, value.captureComplete, value.localStopComplete == nil else { throw Self.failure() }
            value.cleanupComplete = true
            try write(value)
        }
    }

    /// Local Auth retirement never certifies server cleanup or closure preparation.
    /// Preserve original unfinished cleanup separately; it grants no active access.
    func beginLocal(target: Target, original: Original?, keepsLogin: Bool = false) throws -> Record {
        try transaction {
            let prior = try read()
            if let prior {
                guard !prior.cleanupComplete, prior.captureComplete, prior.original == original,
                      prior.localStopComplete != nil || (original != nil &&
                        (prior.target.ownerId == nil || prior.target.ownerId == original?.binding.ownerId)) else { throw Self.failure() }
            }
            let value = Record(version: 1, id: prior?.id ?? UUID().uuidString.lowercased(), target: target,
                               captureComplete: true, original: original, cleanupComplete: false,
                               publicationOnly: nil, localStopComplete: false)
            if let original, !keepsLogin {
                let directory = deferredDirectory.appendingPathComponent(original.binding.ownerId, isDirectory: true)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                guard directory.resolvingSymlinksInPath().standardizedFileURL == directory.standardizedFileURL else { throw Self.failure() }
                let deferred = directory.appendingPathComponent("retirement-\(value.id).json")
                if !FileManager.default.fileExists(atPath: deferred.path) { try write(prior ?? value, to: deferred) }
            }
            try write(value)
            return value
        }
    }

    func finishLocalStop(id: String, target: Target, original: Original?) throws {
        try transaction {
            guard var value = try read(), value.id == id, value.target == target,
                  value.original == original, value.localStopComplete != nil else { throw Self.failure() }
            value.localStopComplete = true
            try write(value)
        }
    }

    /// A late response may remove only its own deferred metadata, never current
    /// custody or another login's proof. This creates no closure preparation.
    func confirmDeferredCleanup(id: String, original: Original) throws {
        try transaction {
            guard UUID(uuidString: id)?.uuidString.lowercased() == id else { throw Self.failure() }
            let directory = deferredDirectory.appendingPathComponent(original.binding.ownerId, isDirectory: true)
            let deferred = directory.appendingPathComponent("retirement-\(id).json")
            guard deferred.resolvingSymlinksInPath().standardizedFileURL == deferred.standardizedFileURL else { throw Self.failure() }
            let saved = try JSONDecoder().decode(Record.self, from: Data(contentsOf: deferred))
            guard saved.id == id, saved.captureComplete, saved.original == original else { throw Self.failure() }
            try FileManager.default.removeItem(at: deferred)
            try syncDirectory(directory: directory)
        }
    }

    /// The lock spans both custody validation and the actual synchronous Keychain
    /// mutation/readback. A competing process cannot retarget between those steps.
    func commit(id: String?, target: Target, currentOriginal: () throws -> Original? = { nil }, persist: () throws -> GuguIOSStoredSession?) throws {
        try transaction {
            if let id {
                guard let value = try read(), value.id == id, (value.cleanupComplete || value.localStopComplete == true),
                      value.captureComplete, !value.isPublicationOnly,
                      value.target == target else { throw Self.failure() }
                if value.localStopComplete != nil, try value.original != currentOriginal() { throw Self.failure() }
            } else {
                guard try read() == nil else { throw Self.failure() }
            }
            let stored = try persist()
            guard target.matches(stored) else {
                throw GuguHostFailure(code: "auth_storage_invalid", message: "Native login write differs from its prepared target")
            }
            if id != nil {
                try FileManager.default.removeItem(at: path)
                try syncDirectory()
            }
        }
    }

    /// A crash after the verified cleanup and exact Keychain commit needs no new
    /// remote mutation. An incomplete cleanup or a different token stays sealed.
    @discardableResult func recoverCommittedWrite(stored: GuguIOSStoredSession?) throws -> Bool {
        try transaction {
            guard let value = try read(), !value.isPublicationOnly, (value.cleanupComplete || value.localStopComplete == true), value.captureComplete,
                  value.target.matches(stored) else { return false }
            try FileManager.default.removeItem(at: path)
            try syncDirectory()
            return true
        }
    }

    /// Ordinary publication stop leaves the saved Auth session untouched. Only
    /// its exact completed cleanup can release this separate custody record.
    func finishPublicationStop(id: String, stored: GuguIOSStoredSession?) throws {
        try transaction {
            guard let value = try read(), value.id == id, value.isPublicationOnly,
                  value.captureComplete, value.cleanupComplete, value.localStopComplete == nil,
                  value.target.matches(stored) else { throw Self.failure() }
            try FileManager.default.removeItem(at: path)
            try syncDirectory()
        }
    }

    /// A publication stop superseded by a refresh of the same login whose stored token expired:
    /// the owner stays on this device, so after a local stop the record is released without
    /// the remote cleanup that token can no longer authorize.
    func releasePublicationStop(id: String, stored: GuguIOSStoredSession?) throws {
        try transaction {
            guard let value = try read(), value.id == id, value.isPublicationOnly,
                  value.captureComplete, value.target.matches(stored) else { throw Self.failure() }
            try FileManager.default.removeItem(at: path)
            try syncDirectory()
        }
    }

    /// Receipt storage stays available without preparation, but only a matching
    /// completed sign-out can grant a native cancellation binding.
    func preparedSignOut(expectedOwnerId: String, current: () throws -> Original?) throws -> SignOutPreparation? {
        try transaction {
            guard let value = try read(),
                  !value.isPublicationOnly, value.target.ownerId == nil, value.target.accessSHA256 == nil,
                  value.captureComplete, value.cleanupComplete,
                  value.original?.binding.ownerId == expectedOwnerId else { return nil }
            guard let original = try current(), value.original == original else { return nil }
            return SignOutPreparation(id: value.id, original: original)
        }
    }

    /// Compare the captured round and original main scope under the commit lock.
    /// A different target, unfinished cleanup or changed login stays sealed.
    @discardableResult func cancelSignOut(_ preparation: SignOutPreparation, current: () throws -> Original?) throws -> Bool {
        try transaction {
            guard Self.uuid(preparation.id), try current() == preparation.original else { throw Self.staleCancellation() }
            guard let value = try read() else { return false }
            guard value.id == preparation.id, !value.isPublicationOnly, value.target.ownerId == nil, value.target.accessSHA256 == nil,
                  value.captureComplete, value.cleanupComplete, value.original == preparation.original else {
                throw Self.staleCancellation()
            }
            try FileManager.default.removeItem(at: path)
            try syncDirectory()
            return true
        }
    }

    /// A local erase cannot consume another identity's pending auth commit.
    /// No network validation is possible after confirmed account closure.
    func prepareLocalErase(ownerId: String) throws -> Bool {
        try transaction {
            guard let value = try read() else { return true }
            let original = value.original?.binding.ownerId, target = value.target.ownerId
            guard original == ownerId || target == ownerId else { return true }
            guard (original == nil || original == ownerId), (target == nil || target == ownerId),
                  value.captureComplete, value.cleanupComplete else { return false }
            try FileManager.default.removeItem(at: path)
            try syncDirectory()
            return true
        }
    }

    static func digest(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func transaction<T>(_ work: () throws -> T) throws -> T {
        lock.lock(); defer { lock.unlock() }
        let directory = path.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                               attributes: [.posixPermissions: 0o700])
        var protected = directory, flags = URLResourceValues(); flags.isExcludedFromBackup = true
        try protected.setResourceValues(flags)
        let fd = open(path.path + ".lock", O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { close(fd) }
        while flock(fd, LOCK_EX) != 0 {
            guard errno == EINTR else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        }
        defer { flock(fd, LOCK_UN) }
        return try work()
    }

    private func read() throws -> Record? {
        // A directory, dangling symlink or malformed file is a closed barrier.
        var info = stat()
        guard lstat(path.path, &info) == 0 else {
            if errno == ENOENT { return nil }
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        guard (info.st_mode & S_IFMT) == S_IFREG, info.st_size <= 65536 else { throw Self.failure() }
        let value = try JSONDecoder().decode(Record.self, from: Data(contentsOf: path))
        guard value.version == 1, Self.uuid(value.id),
              (value.target.ownerId == nil && value.target.accessSHA256 == nil) ||
                (value.target.ownerId.map(Self.uuid) == true && value.target.accessSHA256.map(Self.hash) == true),
              value.captureComplete || (value.original == nil && !value.cleanupComplete) else { throw Self.failure() }
        guard value.localStopComplete == nil || (value.captureComplete && !value.cleanupComplete && !value.isPublicationOnly) else { throw Self.failure() }
        if let original = value.original {
            try original.binding.validate()
            guard Self.uuid(original.sessionId), Self.hash(original.accessSHA256) else { throw Self.failure() }
        }
        return value
    }

    private func write(_ value: Record, to destination: URL? = nil) throws {
        let path = destination ?? self.path
        let bytes = try JSONEncoder().encode(value)
        #if os(iOS)
        try bytes.write(to: path, options: [.atomic, .completeFileProtection])
        #else
        try bytes.write(to: path, options: .atomic)
        #endif
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
        let file = try FileHandle(forWritingTo: path)
        try file.synchronize(); try file.close()
        try syncDirectory(directory: path.deletingLastPathComponent())
    }

    private func syncDirectory(directory: URL? = nil) throws {
        let fd = open((directory ?? path.deletingLastPathComponent()).path, O_RDONLY | O_CLOEXEC)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        defer { close(fd) }
        guard fsync(fd) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }
    private static func uuid(_ value: String) -> Bool { UUID(uuidString: value)?.uuidString.lowercased() == value }
    private static func hash(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    private static func failure() -> GuguHostFailure {
        .init(code: "retirement_pending", message: "Original credential retirement remains unresolved")
    }
    private static func staleCancellation() -> GuguHostFailure {
        .init(code: "stale_context", message: "Sign-out preparation no longer matches the saved login")
    }
}
