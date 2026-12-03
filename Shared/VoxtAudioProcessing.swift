import Foundation

// Swift adaptation of Voxt internal/dsp and internal/vad, using their default
// parameters at 16 kHz. Modified for Float input and position-based caption
// revisions. Apache-2.0 attribution is in ThirdParty/Voxt.
nonisolated enum VoxtAudioProcessing {
    static func pcm(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return min(32767, max(-32768, value.rounded(.toNearestOrAwayFromZero)))
    }

    static func input(_ samples: [Float]) -> [Double] { samples.map { pcm(Double($0) * 32768) } }
    static func output(_ samples: [Double]) -> [Float] { samples.map { Float($0 / 32768) } }
    static func level(_ frame: ArraySlice<Double>) -> Double {
        guard !frame.isEmpty else { return -120 }
        let power = frame.reduce(0) { $0 + $1 * $1 } / Double(frame.count) / (32768 * 32768)
        return power > 0 ? max(-120, 10 * log10(power)) : -120
    }
    static func peak(_ frame: ArraySlice<Double>) -> Double {
        let value = frame.reduce(0) { max($0, abs($1)) }
        return value > 0 ? 20 * log10(value / 32768) : -120
    }
    static func gain(speech: Double, floor: Double, peak: Double) -> Double {
        guard speech > -120 else { return 0 }
        var gain = 0.0
        if speech < -23 { gain = max(0, min(-23 - speech, 12, -50 - floor, 5 - peak)) }
        if speech > -12 { gain = max(-12 - speech, -6) }
        return abs(gain) < 0.5 ? 0 : gain
    }

    struct Biquad {
        let b0: Double, b1: Double, b2: Double, a1: Double, a2: Double
        var s1 = 0.0, s2 = 0.0
        init(q: Double) {
            let w = 2 * Double.pi * 80 / 16000
            let cw = cos(w), alpha = sin(w) / (2 * q), a0 = 1 + alpha
            b0 = (1 + cw) / 2 / a0; b1 = -(1 + cw) / a0; b2 = b0
            a1 = -2 * cw / a0; a2 = (1 - alpha) / a0
        }
        mutating func step(_ x: Double) -> Double {
            let y = b0 * x + s1
            s1 = b1 * x - a1 * y + s2; s2 = b2 * x - a2 * y
            return y
        }
    }
    struct HighPass {
        var first = Biquad(q: 0.5411961001461970)
        var second = Biquad(q: 1.3065629648763766)
        var primed = false
        mutating func process(_ samples: [Double]) -> [Double] {
            guard !samples.isEmpty else { return [] }
            if !primed {
                let prefix = samples.prefix(320)
                let mean = prefix.reduce(0, +) / Double(prefix.count)
                first.s2 = first.b2 * mean; first.s1 = first.b1 * mean + first.s2
                primed = true
            }
            return samples.map { pcm(second.step(first.step($0))) }
        }
    }
    struct Limiter {
        var gain = 1.0
        mutating func step(_ x: Double) -> Double {
            gain = 1 - (1 - gain) * exp(-1000 / (50 * 16000))
            let ceiling = 32768 * pow(10, -1.0 / 20)
            if abs(x) * gain > ceiling { gain = ceiling / abs(x) }
            return pcm(x * gain)
        }
    }
    struct Detector {
        var floor = -50.0
        var speaking = false
        var position = 0, run = 0, runStart = 0, segmentStart = 0, lastEnd = 0, hang = 0
        var segments: [Range<Int>] = []
        var recent: [Double] = []
        mutating func step(_ energy: Double) {
            let start = position
            position += 320
            recent.append(energy)
            if recent.count > 125 { recent.removeFirst() }
            if speaking {
                if recent.count == 125, let lo = recent.min(), let hi = recent.max(),
                   lo > -96, hi <= -24, hi - lo <= 4, lo > floor { floor = lo }
                if energy >= floor + 6 && energy > -60 { lastEnd = position; hang = 0 }
                else {
                    hang += 1
                    if hang >= 15 { segments.append(segmentStart..<lastEnd); speaking = false; run = 0 }
                }
                if energy < floor && energy > -96 { floor += (energy - floor) * 0.5 }
                return
            }
            if energy > floor + 10 && energy > -60 {
                if run == 0 { runStart = start }
                run += 1
                if run >= 3 { speaking = true; segmentStart = runStart; lastEnd = position; hang = 0 }
                return
            }
            run = 0
            if energy > -96 { floor += (energy - floor) * (energy < floor ? 0.5 : 1 - exp(-20.0 / 750)) }
        }
    }

    static func fileAsync(_ samples: [Float]) async throws -> [Float] {
        let worker = Task.detached {
            try Task.checkCancellation()
            if samples.count > 300 * 16000 {
                var stream = Stream()
                var output: [Float] = []
                output.reserveCapacity(samples.count)
                for start in stride(from: 0, to: samples.count, by: 4096) {
                    try Task.checkCancellation()
                    output.append(contentsOf: stream.process(Array(samples[start..<min(start + 4096, samples.count)])))
                }
                try Task.checkCancellation()
                return output
            }
            let output = file(samples)
            try Task.checkCancellation()
            return output
        }
        return try await withTaskCancellationHandler {
            let output = try await worker.value
            try Task.checkCancellation()
            return output
        } onCancel: { worker.cancel() }
    }

    static func file(_ samples: [Float]) -> [Float] {
        var highPass = HighPass()
        let filtered = highPass.process(input(samples))
        let levels = stride(from: 0, to: filtered.count - filtered.count % 320, by: 320).map {
            level(filtered[$0..<$0 + 320])
        }
        let signal = levels.filter { $0 > -96 }.sorted()
        var detector = Detector()
        if !signal.isEmpty {
            let low = signal[Int(Double(signal.count - 1) * 0.10)]
            let high = signal[Int(Double(signal.count - 1) * 0.90)]
            detector.floor = signal.count >= 25 && high - low <= 4 && high <= -24 ? low : min(low, -50)
        }
        for energy in levels { detector.step(energy) }
        if detector.speaking { detector.segments.append(detector.segmentStart..<filtered.count) }
        var power = 0.0, peaks: [Double] = []
        for segment in detector.segments {
            for at in stride(from: segment.lowerBound, to: segment.upperBound - (segment.count % 320), by: 320) {
                let frame = filtered[at..<at + 320], energy = level(frame)
                if energy >= detector.floor + 6 && energy > -60 {
                    power += pow(10, energy / 10); peaks.append(peak(frame))
                }
            }
        }
        peaks.sort()
        let speech = peaks.isEmpty ? -120 : max(-120, 10 * log10(power / Double(peaks.count)))
        let peak = peaks.isEmpty ? -120 : peaks[Int(Double(peaks.count - 1) * 0.99)]
        let factor = pow(10, gain(speech: speech, floor: detector.floor, peak: peak) / 20)
        var limiter = Limiter()
        return output(filtered.map { limiter.step($0 * factor) })
    }

    struct Stream {
        var highPass = HighPass(), detector = Detector(), limiter = Limiter()
        var pending: [Double] = [], recent: [(energy: Double, peak: Double)] = []
        var speaking = false, started = false
        var frames = 0
        var power = 0.0, peak = -120.0, wanted = 0.0, gain = 0.0
        mutating func add(_ energy: Double, _ framePeak: Double) {
            frames += 1
            power += (pow(10, energy / 10) - power) * (frames <= 50 ? 1 / Double(frames) : 1 - exp(-20.0 / 3000))
            peak = max(framePeak, peak - 0.02)
        }
        mutating func process(_ samples: [Float]) -> [Float] {
            let filtered = highPass.process(input(samples))
            pending.append(contentsOf: filtered)
            var offset = 0
            while offset + 320 <= pending.count {
                let frame = pending[offset..<offset + 320], energy = level(frame), framePeak = VoxtAudioProcessing.peak(frame)
                detector.step(energy)
                if detector.speaking && !speaking {
                    for previous in recent where previous.energy >= detector.floor + 6 && previous.energy > -60 {
                        add(previous.energy, previous.peak)
                    }
                }
                speaking = detector.speaking
                if speaking {
                    recent.removeAll(keepingCapacity: true)
                    if energy >= detector.floor + 6 && energy > -60 { add(energy, framePeak) }
                } else {
                    recent.append((energy, framePeak))
                    if recent.count > 3 { recent.removeFirst() }
                }
                offset += 320
            }
            pending.removeFirst(offset)
            if frames >= 3 { wanted = VoxtAudioProcessing.gain(speech: max(-120, 10 * log10(power)), floor: detector.floor, peak: peak) }
            let fast = !started && frames >= 3
            if fast { started = true }
            return output(filtered.map { sample in
                let ms = fast ? 10.0 : (wanted < gain ? 100.0 : 500.0)
                gain += (wanted - gain) * (1 - exp(-1000 / (ms * 16000)))
                return limiter.step(sample * pow(10, gain / 20))
            })
        }
    }

    // Each window is identified by its position in the original recording.
    // Revisions reuse processed samples; only the unseen suffix advances DSP.
    final class Windows {
        private var stream = Stream()
        private var base: Int?
        private var processed: [Float] = []
        func process(_ samples: [Float], start: Int) -> [Float] {
            if base == nil || start < base! || start > base! + processed.count {
                stream = Stream(); base = start; processed = []
            }
            if let base, start > base {
                processed.removeFirst(start - base)
                self.base = start
            }
            if samples.count > processed.count {
                processed.append(contentsOf: stream.process(Array(samples.dropFirst(processed.count))))
            }
            return Array(processed.prefix(samples.count))
        }
    }
}
