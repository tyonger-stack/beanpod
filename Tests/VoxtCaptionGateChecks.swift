import Foundation
import AVFoundation

@main
struct VoxtCaptionGateChecks {
    static func main() throws {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        for kind in ["quiet", "silence", "noise"] {
            let samples: [Float] = (0..<16000).map { index in
                let t = Double(index) / 16000
                if kind == "silence" { return 0 }
                if kind == "noise" { return Float(sin(Double(index * 7919)) * 0.002) }
                if t < 0.3 { return Float(sin(Double(index * 7919)) * 0.0001) }
                return Float(sin(t * 2 * .pi * 220) * 0.006 * (0.5 + 0.5 * sin(t * 2 * .pi * 5)))
            }
            let url = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("caption-\(kind).wav")
            let sink = try MacMicrophoneCapture.Sink(url: url, format: format)
            sink.ingestMono16k(samples, captions: true)
            precondition(!BeanStore.hasSpeech(samples))
            precondition(sink.takeCaptionUpdate(requireRawSpeech: true) == nil)
            let update = sink.takeCaptionUpdate(requireRawSpeech: false)!
            let processed = VoxtAudioProcessing.Windows().process(update.chunk.samples, start: 0)
            let submitted = BeanStore.hasSpeech(processed)
            precondition(submitted == (kind == "quiet"))
            precondition(sink.captionIsCurrent(update))
            sink.close()
            let file = try AVAudioFile(forReading: url)
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(samples.count))!
            var saved: [Float] = []
            while file.framePosition < file.length {
                try file.read(into: buffer)
                precondition(buffer.frameLength > 0)
                saved += Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength)))
            }
            precondition(saved == samples)
            print("PASS \(kind) raw_gate=false optimized_submission=\(submitted) raw_recording_exact=true")
        }
    }
}
