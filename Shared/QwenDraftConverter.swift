import CryptoKit
import Foundation

nonisolated enum QwenDraftConverter {
    struct Result: Sendable {
        let bytes: Int64
        let sha256: String
    }

    enum Failure: LocalizedError {
        case invalid(String)
        var errorDescription: String? {
            switch self { case .invalid(let reason): reason }
        }
    }

    private struct Configuration: Decodable {
        let architectures: [String]
        let aux_hidden_state_layer_ids: [Int]
        let block_size: Int
        let draft_vocab_size: Int
        let mask_token_id: Int
        let sample_from_anchor: Bool
        let sliding_window_non_causal: Bool
        let transformer_layer_config: Layer

        struct Layer: Decodable {
            let model_type: String
            let hidden_size: Int
            let intermediate_size: Int
            let num_hidden_layers: Int
            let num_attention_heads: Int
            let num_key_value_heads: Int
            let head_dim: Int
            let vocab_size: Int
            let max_position_embeddings: Int
            let rms_norm_eps: Float
            let rope_parameters: Rope
            struct Rope: Decodable { let rope_theta: Float }
        }
    }

    private struct Reader {
        let data: Data
        var offset = 0

        mutating func number<T: FixedWidthInteger>(_ type: T.Type) throws -> T {
            let size = MemoryLayout<T>.size
            guard offset >= 0, offset <= data.count - size else { throw Failure.invalid("模型文件不完整") }
            let value = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: offset, as: type) }
            offset += size
            return T(littleEndian: value)
        }

        mutating func string() throws -> String {
            let size = try number(UInt64.self)
            guard size <= data.count, offset <= data.count - Int(size) else { throw Failure.invalid("模型元数据不完整") }
            defer { offset += Int(size) }
            guard let result = String(data: data.subdata(in: offset..<(offset + Int(size))), encoding: .utf8) else {
                throw Failure.invalid("模型元数据编码无效")
            }
            return result
        }

        mutating func skip(_ type: UInt32) throws {
            let widths = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8]
            if type == 8 {
                let size = try number(UInt64.self)
                guard size <= data.count else { throw Failure.invalid("模型元数据超出范围") }
                offset += Int(size)
            } else if type == 9 {
                let element = try number(UInt32.self)
                let count = try number(UInt64.self)
                guard element < widths.count, element != 9, count <= 1_000_000 else {
                    throw Failure.invalid("不支持的模型元数据数组")
                }
                if element == 8 {
                    for _ in 0..<count { try skip(element) }
                } else { offset += Int(count) * widths[Int(element)] }
            } else {
                guard type < widths.count else { throw Failure.invalid("不支持的模型元数据类型") }
                offset += widths[Int(type)]
            }
            guard offset <= data.count else { throw Failure.invalid("模型元数据不完整") }
        }
    }

    private struct Tensor {
        let name: String
        let mappedName: String
        let shape: [Int]
        let start: Int
        let sourceBytes: Int
        let bytes: Int
        let type: UInt32
        let offset: Int
    }

    private static func integer<T: FixedWidthInteger>(_ value: T) -> Data {
        var little = value.littleEndian
        return withUnsafeBytes(of: &little) { Data($0) }
    }

    private static func text(_ value: String) -> Data {
        let bytes = Data(value.utf8)
        return integer(UInt64(bytes.count)) + bytes
    }

    private static func field(_ key: String, _ type: UInt32, _ value: Data) -> Data {
        text(key) + integer(type) + value
    }

    private static func uintField(_ key: String, _ value: Int) -> Data { field(key, 4, integer(UInt32(value))) }
    private static func floatField(_ key: String, _ value: Float) -> Data { field(key, 6, integer(value.bitPattern)) }
    private static func stringField(_ key: String, _ value: String) -> Data { field(key, 8, text(value)) }
    private static func arrayField(_ key: String, _ value: [Int]) -> Data {
        field(key, 9, integer(UInt32(4)) + integer(UInt64(value.count)) + value.reduce(into: Data()) { $0 += integer(UInt32($1)) })
    }

    private static func read(_ file: FileHandle, count: Int, offset: Int) throws -> Data {
        guard count >= 0, offset >= 0 else { throw Failure.invalid("模型文件偏移无效") }
        try file.seek(toOffset: UInt64(offset))
        var result = Data()
        result.reserveCapacity(count)
        while result.count < count {
            guard let part = try file.read(upToCount: count - result.count), !part.isEmpty else { throw Failure.invalid("模型文件不完整") }
            result.append(part)
        }
        return result
    }

    private static func targetFields(_ target: URL, configuration: Configuration) throws -> [Data] {
        let file = try FileHandle(forReadingFrom: target)
        defer { try? file.close() }
        let size = try file.seekToEnd()
        var reader = Reader(data: try read(file, count: Int(min(size, 32 * 1024 * 1024)), offset: 0))
        guard try reader.number(UInt32.self) == 0x46554747, try reader.number(UInt32.self) == 3 else { throw Failure.invalid("主模型必须为 GGUF v3") }
        _ = try reader.number(UInt64.self)
        let count = try reader.number(UInt64.self)
        guard count < 100_000 else { throw Failure.invalid("模型元数据数量无效") }
        var arch = ""
        var embedding = 0
        var layers = 0
        var vocabulary = 0
        var tokenizer: [Data] = []
        for _ in 0..<count {
            let start = reader.offset
            let key = try reader.string()
            let type = try reader.number(UInt32.self)
            var value = reader
            try reader.skip(type)
            if key == "general.architecture", type == 8 { arch = try value.string() }
            if key == "qwen3vl.embedding_length", type == 4 { embedding = Int(try value.number(UInt32.self)) }
            if key == "qwen3vl.block_count", type == 4 { layers = Int(try value.number(UInt32.self)) }
            if key == "tokenizer.ggml.tokens", type == 9 {
                _ = try value.number(UInt32.self)
                vocabulary = Int(try value.number(UInt64.self))
            }
            if key.hasPrefix("tokenizer."), key != "tokenizer.ggml.mask_token_id" { tokenizer.append(reader.data.subdata(in: start..<reader.offset)) }
        }
        let layer = configuration.transformer_layer_config
        guard arch == "qwen3vl", embedding == layer.hidden_size, vocabulary == layer.vocab_size,
              !configuration.aux_hidden_state_layer_ids.isEmpty,
              configuration.aux_hidden_state_layer_ids.allSatisfy({ $0 >= 0 && $0 < layers }) else {
            throw Failure.invalid("主模型与草稿模型不匹配，请下载同一规格的 Qwen3-ASR 模型")
        }
        return tokenizer
    }

    private static func metadata(_ configuration: Configuration, tokenizer: [Data]) throws -> [Data] {
        let layer = configuration.transformer_layer_config
        guard configuration.architectures.first == "DFlashDraftModel", layer.model_type == "qwen3",
              !configuration.sample_from_anchor, !configuration.sliding_window_non_causal,
              [1024, 2048].contains(layer.hidden_size), layer.num_hidden_layers == 5,
              layer.head_dim == 128, layer.num_attention_heads == 16, layer.num_key_value_heads == 8,
              configuration.block_size == 8, configuration.mask_token_id == 151705, configuration.draft_vocab_size == 48000,
              layer.vocab_size == 151936, layer.intermediate_size == layer.hidden_size * 3,
              layer.rope_parameters.rope_theta.isFinite, layer.rms_norm_eps.isFinite, layer.rms_norm_eps > 0 else {
            throw Failure.invalid("不支持的 Qwen3-ASR 草稿检查点")
        }
        let tier = layer.hidden_size == 2048 ? "1.7B" : "0.6B"
        return [
            stringField("general.architecture", "dflash"), stringField("general.name", "Qwen3-ASR-\(tier)-DFlash"),
            uintField("general.file_type", 1), uintField("general.alignment", 32),
            uintField("dflash.context_length", layer.max_position_embeddings), uintField("dflash.embedding_length", layer.hidden_size),
            uintField("dflash.block_count", layer.num_hidden_layers), uintField("dflash.feed_forward_length", layer.intermediate_size),
            uintField("dflash.attention.head_count", layer.num_attention_heads), uintField("dflash.attention.head_count_kv", layer.num_key_value_heads),
            uintField("dflash.attention.key_length", layer.head_dim), uintField("dflash.attention.value_length", layer.head_dim),
            floatField("dflash.attention.layer_norm_rms_epsilon", layer.rms_norm_eps), field("dflash.attention.causal", 7, Data([1])),
            uintField("dflash.rope.dimension_count", layer.head_dim), floatField("dflash.rope.freq_base", layer.rope_parameters.rope_theta),
            arrayField("dflash.rope.dimension_sections", [layer.head_dim / 2, 0, 0, 0]), uintField("dflash.block_size", configuration.block_size),
            arrayField("dflash.target_layers", configuration.aux_hidden_state_layer_ids), uintField("tokenizer.ggml.mask_token_id", configuration.mask_token_id),
        ] + tokenizer
    }

    private static func tensorLayout(_ header: [String: Any], configuration: Configuration, sourceSize: Int, headerLength: Int) throws -> [Tensor] {
        let layer = configuration.transformer_layer_config
        let hidden = layer.hidden_size
        let query = layer.head_dim * layer.num_attention_heads
        let keyValue = layer.head_dim * layer.num_key_value_heads
        var expected: [String: (String, [Int])] = [
            "d2t": ("d2t", [configuration.draft_vocab_size]), "fc.weight": ("fc.weight", [hidden, hidden * configuration.aux_hidden_state_layer_ids.count]),
            "hidden_norm.weight": ("enc.output_norm.weight", [hidden]), "norm.weight": ("output_norm.weight", [hidden]),
            "lm_head.weight": ("output.weight", [configuration.draft_vocab_size, hidden]),
        ]
        let perLayer: [String: (String, [Int])] = [
            "input_layernorm.weight": ("attn_norm.weight", [hidden]), "post_attention_layernorm.weight": ("ffn_norm.weight", [hidden]),
            "self_attn.q_proj.weight": ("attn_q.weight", [query, hidden]), "self_attn.k_proj.weight": ("attn_k.weight", [keyValue, hidden]),
            "self_attn.v_proj.weight": ("attn_v.weight", [keyValue, hidden]), "self_attn.o_proj.weight": ("attn_output.weight", [hidden, query]),
            "self_attn.q_norm.weight": ("attn_q_norm.weight", [layer.head_dim]), "self_attn.k_norm.weight": ("attn_k_norm.weight", [layer.head_dim]),
            "mlp.gate_proj.weight": ("ffn_gate.weight", [layer.intermediate_size, hidden]), "mlp.up_proj.weight": ("ffn_up.weight", [layer.intermediate_size, hidden]),
            "mlp.down_proj.weight": ("ffn_down.weight", [hidden, layer.intermediate_size]),
        ]
        for index in 0..<layer.num_hidden_layers {
            for (name, entry) in perLayer { expected["layers.\(index).\(name)"] = ("blk.\(index).\(entry.0)", entry.1) }
        }
        let names = header.keys.filter { $0 != "__metadata__" && $0 != "t2d" }.sorted()
        guard names == expected.keys.sorted() else { throw Failure.invalid("草稿权重缺失或包含不支持的张量") }
        var offset = 0
        return try names.map { name in
            let wanted = expected[name]!
            guard let info = header[name] as? [String: Any], let shape = info["shape"] as? [Int], shape == wanted.1,
                  let positions = info["data_offsets"] as? [Int], positions.count == 2,
                  let dtype = info["dtype"] as? String, dtype == (name == "d2t" ? "I64" : "BF16") else {
                throw Failure.invalid("草稿权重尺寸或类型不符 \(name)")
            }
            let elements = shape.reduce(1, *)
            let sourceBytes = elements * (name == "d2t" ? 8 : 2)
            guard positions[0] >= 0, positions[1] >= positions[0], positions[1] - positions[0] == sourceBytes,
                  positions[1] <= sourceSize - headerLength - 8 else { throw Failure.invalid("草稿权重不完整 \(name)") }
            let type: UInt32 = name == "d2t" ? 27 : shape.count == 1 ? 0 : 1
            let bytes = elements * (type == 27 ? 8 : type == 0 ? 4 : 2)
            defer { offset += (bytes + 31) / 32 * 32 }
            return Tensor(name: name, mappedName: wanted.0, shape: shape, start: positions[0], sourceBytes: sourceBytes, bytes: bytes, type: type, offset: offset)
        }
    }

    private static func half(_ bits: UInt16) -> UInt16 {
        let sign = bits & 0x8000
        let exponent = Int((bits >> 7) & 255)
        let fraction = Int(bits & 127)
        if exponent == 255 { return sign | 0x7c00 | (fraction > 0 ? 0x200 : 0) }
        let halfExponent = exponent - 112
        if halfExponent >= 31 { return sign | 0x7c00 }
        if halfExponent > 0 { return sign | UInt16(halfExponent << 10) | UInt16(fraction << 3) }
        if halfExponent < -10 { return sign }
        let significant = (0x80 | fraction) << 3
        let shift = 1 - halfExponent
        let quotient = significant >> shift
        let remainder = significant & ((1 << shift) - 1)
        let midpoint = 1 << (shift - 1)
        let rounded = quotient + ((remainder > midpoint || (remainder == midpoint && quotient & 1 == 1)) ? 1 : 0)
        return sign | UInt16(rounded)
    }

    static func convert(target: URL, config: URL, weights: URL, output: URL) throws -> Result {
        try Task.checkCancellation()
        guard ![target, config, weights].contains(where: { $0.standardizedFileURL == output.standardizedFileURL }) else { throw Failure.invalid("输出路径不能覆盖模型源文件") }
        let configuration = try JSONDecoder().decode(Configuration.self, from: Data(contentsOf: config))
        let fields = try metadata(configuration, tokenizer: targetFields(target, configuration: configuration))
        let source = try FileHandle(forReadingFrom: weights)
        defer { try? source.close() }
        let sourceSize = Int(try source.seekToEnd())
        var prefix = Reader(data: try read(source, count: 8, offset: 0))
        let length = try prefix.number(UInt64.self)
        guard length <= 32 * 1024 * 1024 else { throw Failure.invalid("草稿权重头无效") }
        let headerLength = Int(length)
        guard let header = try JSONSerialization.jsonObject(with: read(source, count: headerLength, offset: 8)) as? [String: Any] else { throw Failure.invalid("草稿权重头无效") }
        let tensors = try tensorLayout(header, configuration: configuration, sourceSize: sourceSize, headerLength: headerLength)
        var gguf = Data("GGUF".utf8) + integer(UInt32(3)) + integer(UInt64(tensors.count)) + integer(UInt64(fields.count))
        for entry in fields { gguf.append(entry) }
        for tensor in tensors {
            gguf += text(tensor.mappedName) + integer(UInt32(tensor.shape.count))
            for dimension in tensor.shape.reversed() { gguf += integer(UInt64(dimension)) }
            gguf += integer(tensor.type) + integer(UInt64(tensor.offset))
        }
        let manager = FileManager.default
        try manager.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporary = output.appendingPathExtension(UUID().uuidString + ".partial")
        guard manager.createFile(atPath: temporary.path, contents: nil) else { throw Failure.invalid("无法写入草稿模型文件") }
        defer { try? manager.removeItem(at: temporary) }
        let destination = try FileHandle(forWritingTo: temporary)
        defer { try? destination.close() }
        var digest = SHA256()
        var bytes: Int64 = 0
        func write(_ data: Data) throws {
            try destination.write(contentsOf: data)
            digest.update(data: data)
            bytes += Int64(data.count)
        }
        try write(gguf)
        try write(Data(count: Int((32 - bytes % 32) % 32)))
        for tensor in tensors {
            var seen: Set<Int64> = []
            for offset in stride(from: 0, to: tensor.sourceBytes, by: 4 * 1024 * 1024) {
                try Task.checkCancellation()
                var input = try read(source, count: min(4 * 1024 * 1024, tensor.sourceBytes - offset), offset: 8 + headerLength + tensor.start + offset)
                if tensor.type == 27 {
                    try input.withUnsafeMutableBytes { raw in
                        for index in stride(from: 0, to: raw.count, by: 8) {
                            let relative = Int64(littleEndian: raw.loadUnaligned(fromByteOffset: index, as: Int64.self))
                            let (token, overflow) = relative.addingReportingOverflow(Int64((offset + index) / 8))
                            guard !overflow, token >= 0, token < configuration.transformer_layer_config.vocab_size, seen.insert(token).inserted else { throw Failure.invalid("草稿词表映射无效") }
                            raw.storeBytes(of: token.littleEndian, toByteOffset: index, as: Int64.self)
                        }
                    }
                    try write(input)
                } else if tensor.type == 0 {
                    var converted = Data(count: input.count * 2)
                    input.withUnsafeBytes { sourceBytes in
                        converted.withUnsafeMutableBytes { targetBytes in
                            for index in stride(from: 0, to: sourceBytes.count, by: 2) {
                                let bits = UInt16(littleEndian: sourceBytes.loadUnaligned(fromByteOffset: index, as: UInt16.self))
                                targetBytes.storeBytes(of: (UInt32(bits) << 16).littleEndian, toByteOffset: index * 2, as: UInt32.self)
                            }
                        }
                    }
                    try write(converted)
                } else {
                    input.withUnsafeMutableBytes { raw in
                        for index in stride(from: 0, to: raw.count, by: 2) {
                            let bits = UInt16(littleEndian: raw.loadUnaligned(fromByteOffset: index, as: UInt16.self))
                            raw.storeBytes(of: half(bits).littleEndian, toByteOffset: index, as: UInt16.self)
                        }
                    }
                    try write(input)
                }
            }
            try write(Data(count: (32 - tensor.bytes % 32) % 32))
        }
        try Task.checkCancellation()
        try destination.synchronize()
        try destination.close()
        if manager.fileExists(atPath: output.path) {
            _ = try manager.replaceItemAt(output, withItemAt: temporary)
        } else { try manager.moveItem(at: temporary, to: output) }
        return Result(bytes: bytes, sha256: digest.finalize().map { String(format: "%02x", $0) }.joined())
    }
}
