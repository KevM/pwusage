#if canImport(Compression)
    import Foundation
    @testable import PWUsageCore
    import Testing

    @Suite("Gzip")
    struct GzipTests {
        private func data(_ base64: String) throws -> Data {
            try #require(Data(base64Encoded: base64))
        }

        @Test("Inflates a Node gzip stream")
        func inflatesNodeStream() throws {
            let inflated = try Gzip.decompress(data("H4sIAAAAAAAAE8tIzcnJV8hAJwHjUT2NFwAAAA=="))
            #expect(String(bytes: inflated, encoding: .utf8) == "hello hello hello hello")
        }

        @Test("Skips a file name in the header")
        func skipsFileName() throws {
            let inflated = try Gzip.decompress(data("H4sICAAAAAAA/3llYXIuanNvbgDLSM3JyVfIQCcB41E9jRcAAAA="))
            #expect(String(bytes: inflated, encoding: .utf8) == "hello hello hello hello")
        }

        @Test("Rejects bytes that are not gzip")
        func rejectsNonGzip() {
            #expect(throws: Gzip.Error.self) { try Gzip.decompress(Data("{\"version\":1}".utf8)) }
        }

        @Test("Rejects a truncated stream")
        func rejectsTruncated() throws {
            let whole = try data("H4sIAAAAAAAAE8tIzcnJV8hAJwHjUT2NFwAAAA==")
            #expect(throws: Gzip.Error.self) { try Gzip.decompress(whole.prefix(whole.count - 6)) }
        }

        @Test("Rejects a stream whose length does not match its trailer")
        func rejectsWrongLength() throws {
            var bytes = try data("H4sIAAAAAAAAE8tIzcnJV8hAJwHjUT2NFwAAAA==")
            bytes[bytes.count - 4] = 0x30
            #expect(throws: Gzip.Error.self) { try Gzip.decompress(bytes) }
        }
    }
#endif
