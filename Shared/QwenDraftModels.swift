import Foundation
#if os(macOS)
import Darwin
#endif

nonisolated enum QwenDraftModels {
    enum Tier: String, CaseIterable, Identifiable, Sendable {
        case small = "0.6B"
        case large = "1.7B"
        var id: String { rawValue }
    }

    struct Installation: Sendable {
        let tier: Tier
        let modelURL: URL
        let projectorURL: URL
        let draftURL: URL
    }

    static var recommendedTier: Tier {
        #if arch(arm64)
        ProcessInfo.processInfo.physicalMemory >= 16 * 1024 * 1024 * 1024
            && ProcessInfo.processInfo.activeProcessorCount >= 8 ? .large : .small
        #else
        .small
        #endif
    }

    static func folder(_ tier: Tier) -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("BeanPod/Models/qwen3-asr-\(tier.rawValue.lowercased())", isDirectory: true)
    }

    static func files(_ tier: Tier) -> [ModelFile] {
        let targetRepo = "ggml-org/Qwen3-ASR-\(tier.rawValue)-GGUF"
        let draftRepo = "wilsonzheng0327/Qwen3-ASR-\(tier.rawValue)-dflash"
        let targetRevision = tier == .small ? "928ab958557df9aa2ef1c93e0e83c7ad0933fae2" : "3b2c29585c2180452ccb14d3b6b58127f352400d"
        let draftRevision = tier == .small ? "fbf0ce97e3b76d8cd9f3da1791a8872c3d4c3a45" : "23a0db8ae3f0724ccb7227c969a57651ddade2e0"
        return [
            ModelFile(name: "Qwen3-ASR-\(tier.rawValue)-Q8_0.gguf", repo: targetRepo, revision: targetRevision,
                      size: tier == .small ? 804_749_248 : 2_165_035_232,
                      sha256: tier == .small ? "bca259818b50ca7c4c05e9bdb35a5dc04fa039653a6d6f3f0f331f96f6aa1971" : "cd5f5ce9d7c9c03ff47d54d7f2726e63a39e61e3001640c5d08b6e4d3aed1e6d"),
            ModelFile(name: "mmproj-Qwen3-ASR-\(tier.rawValue)-Q8_0.gguf", repo: targetRepo, revision: targetRevision,
                      size: tier == .small ? 214_392_480 : 355_709_376,
                      sha256: tier == .small ? "41a342b5e4c514e968cb756de6cd1b7be39eff43c44c57a2ef5fc6522e36603d" : "24eaf9a96fa94fe36ed0c1de68d44cccdb3f2229ee614e5b1b5bab951bc37883"),
            ModelFile(name: "config.json", repo: draftRepo, revision: draftRevision, size: 1858,
                      sha256: tier == .small ? "de349d2f8494363a3a3641ca6554a3841e001f769de089974a5349c9580931da" : "890b34fd509f74fa8aeceaaea921d5d9a7110f177b75185aa54d4edb9f6af4e1"),
            ModelFile(name: "model.safetensors", repo: draftRepo, revision: draftRevision,
                      size: tier == .small ? 262_451_248 : 725_684_336,
                      sha256: tier == .small ? "bbfc427b9e57cb3663d23ab796d05ca82070bbdfe4c42dc9a5813430a0ace219" : "00c32b078e3613073c0437e69519eb7811cbf97fcbd0066d05d62be7273670b8"),
        ]
    }

    static func draftName(_ tier: Tier) -> String { "Qwen3-ASR-\(tier.rawValue)-DFlash.gguf" }

    static func expectedDraft(_ tier: Tier) -> (bytes: Int64, sha256: String) {
        tier == .small
            ? (268_252_576, "dfb15edd2040061fa0c03a14601ad90b57fa772795c93a39f2b1d9c595e5de7b")
            : (731_510_400, "0c92384caf22bc533fe1b911c2954638b5bfd332bf0c44b09f382915a8200349")
    }

    static func targetInstalled(_ tier: Tier) -> (model: URL, projector: URL)? {
        let manifest = files(tier)
        let model = folder(tier).appendingPathComponent(manifest[0].name)
        let projector = folder(tier).appendingPathComponent(manifest[1].name)
        guard DownloadJob.fileSize(model) == manifest[0].size, DownloadJob.fileSize(projector) == manifest[1].size else { return nil }
        return (model, projector)
    }

    static func installed(_ tier: Tier) -> Installation? {
        guard let target = targetInstalled(tier) else { return nil }
        let draft = folder(tier).appendingPathComponent(draftName(tier))
        guard DownloadJob.fileSize(draft) == expectedDraft(tier).bytes else { return nil }
        return Installation(tier: tier, modelURL: target.model, projectorURL: target.projector, draftURL: draft)
    }

    static func install(_ tier: Tier, cachedDirectory: URL? = nil, progress: @escaping @Sendable (Double, String) -> Void = { _, _ in }) async throws -> Installation {
        let manifest = files(tier)
        let directory = folder(tier)
        let manager = FileManager.default
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        let work = directory.appendingPathComponent(".prepare-" + UUID().uuidString, isDirectory: true)
        try manager.createDirectory(at: work, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: work) }
        let total = manifest.reduce(Int64(0)) { $0 + $1.size }
        var completed: Int64 = 0
        for asset in manifest.prefix(2) {
            let before = completed
            try await download(asset, to: directory.appendingPathComponent(asset.name), cachedDirectory: cachedDirectory) { received in
                progress(0.95 * Double(before + received) / Double(total), "正在下载 \(asset.name)")
            }
            completed += asset.size
        }
        let draft = directory.appendingPathComponent(draftName(tier))
        let expected = expectedDraft(tier)
        progress(0.95 * Double(completed) / Double(total), "正在验证 DFlash 草稿模型")
        if DownloadJob.fileSize(draft) != expected.bytes || DownloadJob.sha256(of: draft) != expected.sha256 {
            for asset in manifest.suffix(2) {
                let before = completed
                try await download(asset, to: work.appendingPathComponent(asset.name), cachedDirectory: cachedDirectory) { received in
                    progress(0.95 * Double(before + received) / Double(total), "正在下载 \(asset.name)")
                }
                completed += asset.size
            }
            try Task.checkCancellation()
            progress(0.99, "正在准备本机草稿模型")
            let output = work.appendingPathComponent(draftName(tier))
            let conversion = Task.detached(priority: .utility) {
                try QwenDraftConverter.convert(target: directory.appendingPathComponent(manifest[0].name),
                                               config: work.appendingPathComponent("config.json"),
                                               weights: work.appendingPathComponent("model.safetensors"), output: output)
            }
            let result = try await withTaskCancellationHandler(operation: { try await conversion.value }, onCancel: { conversion.cancel() })
            try Task.checkCancellation()
            guard result.bytes == expected.bytes, result.sha256 == expected.sha256 else { throw QwenDraftConverter.Failure.invalid("转换后的草稿模型校验失败") }
            try replace(output, at: draft)
        }
        try Task.checkCancellation()
        guard let ready = installed(tier) else { throw QwenDraftConverter.Failure.invalid("本机模型文件不完整") }
        progress(1, "Qwen3-ASR \(tier.rawValue) 和草稿模型已就绪")
        return ready
    }

    private static func download(_ asset: ModelFile, to destination: URL, cachedDirectory: URL?, progress: @escaping @Sendable (Int64) -> Void) async throws {
        try Task.checkCancellation()
        if DownloadJob.fileSize(destination) == asset.size, DownloadJob.sha256(of: destination) == asset.sha256 {
            try Task.checkCancellation()
            progress(asset.size)
            return
        }
        if let cached = cachedDirectory?.appendingPathComponent(asset.name), FileManager.default.fileExists(atPath: cached.path) {
            guard DownloadJob.fileSize(cached) == asset.size, DownloadJob.sha256(of: cached) == asset.sha256 else { throw QwenDraftConverter.Failure.invalid("缓存模型文件校验失败 \(asset.name)") }
            let temporary = destination.appendingPathExtension(UUID().uuidString + ".cached")
            defer { try? FileManager.default.removeItem(at: temporary) }
            try copyCached(cached, to: temporary)
            guard DownloadJob.sha256(of: temporary) == asset.sha256 else { throw QwenDraftConverter.Failure.invalid("缓存模型在复制时发生变化") }
            try Task.checkCancellation()
            try replace(temporary, at: destination)
            progress(asset.size)
            return
        }
        var lastError: Error = QwenDraftConverter.Failure.invalid("模型下载失败")
        for source in ModelSource.allCases {
            try Task.checkCancellation()
            do {
                let request = URLRequest(url: source.url(asset), timeoutInterval: 120)
                let delegate = DownloadProgress(progress: progress)
                let (temporary, response) = try await URLSession.shared.download(for: request, delegate: delegate)
                defer { try? FileManager.default.removeItem(at: temporary) }
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw QwenDraftConverter.Failure.invalid("模型下载服务器返回错误") }
                guard DownloadJob.fileSize(temporary) == asset.size, DownloadJob.sha256(of: temporary) == asset.sha256 else {
                    throw QwenDraftConverter.Failure.invalid("\(asset.name) 下载校验失败")
                }
                try Task.checkCancellation()
                try replace(temporary, at: destination)
                progress(asset.size)
                return
            } catch {
                try Task.checkCancellation()
                if (error as NSError).domain == NSCocoaErrorDomain { throw error }
                lastError = error
            }
        }
        throw lastError
    }

    private static func copyCached(_ source: URL, to destination: URL) throws {
        #if os(macOS)
        let copied = source.withUnsafeFileSystemRepresentation { sourcePath in
            destination.withUnsafeFileSystemRepresentation { targetPath in
                guard let sourcePath, let targetPath else { return false }
                return clonefile(sourcePath, targetPath, 0) == 0
            }
        }
        if copied { return }
        #endif
        try FileManager.default.copyItem(at: source, to: destination)
    }

    private static func replace(_ source: URL, at destination: URL) throws {
        let manager = FileManager.default
        if manager.fileExists(atPath: destination.path) { _ = try manager.replaceItemAt(destination, withItemAt: source) }
        else { try manager.moveItem(at: source, to: destination) }
    }

    private final class DownloadProgress: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
        let progress: @Sendable (Int64) -> Void
        init(progress: @escaping @Sendable (Int64) -> Void) { self.progress = progress }
        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
            progress(totalBytesWritten)
        }
    }
}
