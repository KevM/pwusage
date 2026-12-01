#if canImport(Compression)
    import Compression
    import Foundation

    /// Inflates a single-member gzip stream (RFC 1952), such as a settled-year day file.
    public enum Gzip {
        public enum Error: Swift.Error, Equatable {
            case notGzip
            case truncated
            case tooLarge
            case corrupt
        }

        /// Year files inflate to a few megabytes; refuse anything claiming far more.
        public static let maxInflatedBytes = 64 * 1024 * 1024

        public static func decompress(_ data: Data) throws -> Data {
            let bytes = [UInt8](data)
            let start = try deflateStart(bytes)
            guard bytes.count >= start + 8 else { throw Error.truncated }
            let trailer = bytes.count - 8
            let expected = Int(bytes[trailer + 4]) | Int(bytes[trailer + 5]) << 8
                | Int(bytes[trailer + 6]) << 16 | Int(bytes[trailer + 7]) << 24
            guard expected <= maxInflatedBytes else { throw Error.tooLarge }
            // One spare byte: a stream longer than its trailer says fills it and is caught below.
            var output = [UInt8](repeating: 0, count: expected + 1)
            let written = bytes[start ..< trailer].withUnsafeBufferPointer { source in
                output.withUnsafeMutableBufferPointer { destination in
                    guard let from = source.baseAddress, let into = destination.baseAddress else { return 0 }
                    return compression_decode_buffer(into, destination.count, from, source.count, nil, COMPRESSION_ZLIB)
                }
            }
            guard written == expected else { throw Error.corrupt }
            return Data(output.prefix(expected))
        }

        /// Offset of the DEFLATE data after the header and its optional fields.
        private static func deflateStart(_ bytes: [UInt8]) throws -> Int {
            guard bytes.count >= 18, bytes[0] == 0x1F, bytes[1] == 0x8B, bytes[2] == 8 else { throw Error.notGzip }
            let flags = bytes[3]
            var offset = 10
            if flags & 0x04 != 0 {
                guard bytes.count > offset + 1 else { throw Error.truncated }
                offset += 2 + (Int(bytes[offset]) | Int(bytes[offset + 1]) << 8)
            }
            for flag: UInt8 in [0x08, 0x10] where flags & flag != 0 {
                guard let end = bytes[min(offset, bytes.count)...].firstIndex(of: 0) else { throw Error.truncated }
                offset = end + 1
            }
            if flags & 0x02 != 0 { offset += 2 }
            guard offset < bytes.count else { throw Error.truncated }
            return offset
        }
    }
#endif
