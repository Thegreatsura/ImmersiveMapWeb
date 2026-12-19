// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// Companion to camera-cadence.mjs. Only the test window is included.
// No images are retained. Each output line contains a timestamp and a frame ID.
import CoreMedia
import Foundation
import ScreenCaptureKit

final class MarkerReader: NSObject, SCStreamOutput, SCStreamDelegate {
    private var origin: (Int, Int)?
    private var lastID = -1

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        FileHandle.standardError.write(Data("\(error)\n".utf8))
        exit(1)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let image = sample.imageBuffer,
            let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
            let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue
        else { return }
        guard CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(image) else { return }
        let p = base.assumingMemoryBound(to: UInt8.self)
        let pitch = CVPixelBufferGetBytesPerRow(image)
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        // BGRA. The row starts with magenta, ends with cyan and carries 16 bits in between.
        func marked(_ x: Int, _ y: Int) -> Bool {
            guard x + 17 * 32 < width, y < height else { return false }
            let i = y * pitch + 4 * x
            let j = i + 17 * 32 * 4
            return p[i] > 155 && p[i + 1] < 105 && p[i + 2] > 155
                && p[j] > 155 && p[j + 1] > 155 && p[j + 2] < 165
        }
        if let (x, y) = origin, !marked(x, y) { origin = nil }
        if origin == nil {
            search: for y in stride(from: 0, to: height - 16, by: 8) {
                for x in stride(from: 0, to: width - 17 * 32 - 16, by: 8) {
                    if marked(x, y) && marked(x + 16, y + 16) {
                        origin = (x + 8, y + 8)
                        break search
                    }
                }
            }
        }
        guard let (x, y) = origin else { return }
        var id = 0
        for bit in 0..<16 {
            let value = p[y * pitch + (x + 32 * (bit + 1)) * 4]
            if value > 128 { id |= 1 << bit }
        }
        if id != lastID {
            print(sample.presentationTimeStamp.seconds, id)
            fflush(stdout)
            lastID = id
        }
    }
}

@main
struct Capture {
    static func main() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard CommandLine.arguments.count == 2,
            let window = content.windows.first(where: {
                $0.title?.contains(CommandLine.arguments[1]) == true && $0.owningApplication?.bundleIdentifier == "com.google.Chrome"
            }),
            let display = content.displays.first(where: {
                $0.frame.contains(CGPoint(x: window.frame.midX, y: window.frame.midY))
            })
        else { throw NSError(domain: "Cannot locate the Chrome test window", code: 1) }
        let config = SCStreamConfiguration()
        config.width = display.width * 2
        config.height = display.height * 2
        config.showsCursor = false
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value: 1, timescale: 120)
        config.queueDepth = 5
        let reader = MarkerReader()
        let filter = SCContentFilter(display: display, including: [window])
        let stream = SCStream(filter: filter, configuration: config, delegate: reader)
        try stream.addStreamOutput(reader, type: .screen, sampleHandlerQueue: DispatchQueue(label: "camera-sample"))
        try await stream.startCapture()
        print("ready")
        fflush(stdout)
        _ = await Task.detached { readLine() }.value
        try await stream.stopCapture()
    }
}
