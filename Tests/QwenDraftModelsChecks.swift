import Foundation

@main struct QwenDraftModelsChecks {
    static func main() async throws {
        guard CommandLine.arguments.count == 3 else {
            throw QwenDraftConverter.Failure.invalid("Usage: checks canonical-0.6B-fixture-directory canonical-1.7B-fixture-directory")
        }
        for (index, tier) in QwenDraftModels.Tier.allCases.enumerated() {
            let directory = URL(fileURLWithPath: CommandLine.arguments[index + 1], isDirectory: true)
            let manifest = QwenDraftModels.files(tier)
            for asset in manifest {
                let file = directory.appendingPathComponent(asset.name)
                guard DownloadJob.fileSize(file) == asset.size, DownloadJob.sha256(of: file) == asset.sha256 else {
                    throw QwenDraftConverter.Failure.invalid("Fixture hash mismatch \(file.path)")
                }
            }
            let installation = try await QwenDraftModels.install(tier, cachedDirectory: directory) { fraction, message in
                print("\(tier.rawValue) \(Int(fraction * 100))% \(message)")
            }
            let expected = QwenDraftModels.expectedDraft(tier)
            guard DownloadJob.fileSize(installation.draftURL) == expected.bytes,
                  DownloadJob.sha256(of: installation.draftURL) == expected.sha256,
                  QwenDraftModels.installed(tier) != nil, QwenDraftModels.targetInstalled(tier) != nil else {
                throw QwenDraftConverter.Failure.invalid("Installed pair validation failed")
            }
            print("PASS \(tier.rawValue) \(installation.draftURL.path) \(expected.sha256)")
            let cancelled = Task {
                try Task.checkCancellation()
                return try await QwenDraftModels.install(tier, cachedDirectory: directory)
            }
            cancelled.cancel()
            do {
                _ = try await cancelled.value
                throw QwenDraftConverter.Failure.invalid("Cancelled install unexpectedly succeeded")
            } catch is CancellationError {
                guard DownloadJob.sha256(of: installation.draftURL) == expected.sha256 else {
                    throw QwenDraftConverter.Failure.invalid("Cancellation changed the installed draft")
                }
                print("PASS cancelled install preserves \(tier.rawValue)")
            }
        }
        let first = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let second = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let mismatchedOutput = FileManager.default.temporaryDirectory.appendingPathComponent("beanpod-mismatch-" + UUID().uuidString + ".gguf")
        defer { try? FileManager.default.removeItem(at: mismatchedOutput) }
        do {
            _ = try QwenDraftConverter.convert(target: first.appendingPathComponent(QwenDraftModels.files(.small)[0].name),
                                                config: second.appendingPathComponent("config.json"),
                                                weights: second.appendingPathComponent("model.safetensors"), output: mismatchedOutput)
            throw QwenDraftConverter.Failure.invalid("Mismatched pair unexpectedly converted")
        } catch QwenDraftConverter.Failure.invalid(let reason) {
            guard reason.contains("不匹配") else { throw QwenDraftConverter.Failure.invalid(reason) }
            guard !FileManager.default.fileExists(atPath: mismatchedOutput.path) else {
                throw QwenDraftConverter.Failure.invalid("Mismatched pair created output")
            }
            print("PASS mismatched pair rejected before output creation")
        }
        print("recommendedTier=\(QwenDraftModels.recommendedTier.rawValue)")
    }
}
