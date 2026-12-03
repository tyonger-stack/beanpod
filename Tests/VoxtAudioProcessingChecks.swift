import Foundation

@main
struct VoxtAudioProcessingChecks {
    static func read(_ path: String) throws -> [Float] {
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        return stride(from: 0, to: data.count, by: 2).map {
            Float(Int16(bitPattern: UInt16(data[$0]) | UInt16(data[$0 + 1]) << 8)) / 32768
        }
    }
    static func check(_ actual: [Float], _ expected: [Float], _ name: String) {
        precondition(actual.count == expected.count, "\(name) sample count changed")
        let error = zip(actual, expected).map { abs(Double($0) - Double($1)) * 32768 }.max() ?? 0
        precondition(error <= 1, "\(name) upstream mismatch \(error) PCM units")
        print("PASS \(name) count=\(actual.count) max_pcm_difference=\(error)")
    }
    static func main() throws {
        for name in ["quiet", "silence", "noise", "clips", "mixed", "short"] {
            let path = CommandLine.arguments[1] + "/" + name + ".pcm"
            let input = try read(path)
            let file = VoxtAudioProcessing.file(input)
            check(file, try read(path + ".file"), name + " file")
            precondition(file.allSatisfy { abs($0) <= Float(pow(10, -1.0 / 20)) + 1 / 32768 })
            var stream = VoxtAudioProcessing.Stream()
            var result: [Float] = []
            let windows = VoxtAudioProcessing.Windows()
            var accumulated: [Float] = []
            for start in stride(from: 0, to: input.count, by: 1600) {
                let chunk = Array(input[start..<min(input.count, start + 1600)])
                result += stream.process(chunk)
                accumulated += chunk
                check(windows.process(accumulated, start: 0), result, name + " revision \(start)")
                check(windows.process(accumulated, start: 0), result, name + " repeated revision \(start)")
            }
            check(result, try read(path + ".stream"), name + " stream")
            let tailStart = min(1600, input.count)
            check(windows.process(Array(input.dropFirst(tailStart)), start: tailStart), Array(result.dropFirst(tailStart)), name + " committed window")
        }
        print("PASS all upstream file/stream fixtures, ceiling, revision caching")
    }
}
