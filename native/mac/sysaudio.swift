// sysaudio — capte le son de tout le Mac (ScreenCaptureKit, macOS 13+)
// et l'écrit sur la sortie standard : PCM float 32 bits, mono, à la fréquence demandée.
// Utilisé par Interprète visio (Fabrice M.).
import Foundation
import ScreenCaptureKit
import CoreMedia
import AVFoundation

func logErr(_ s: String) {
    FileHandle.standardError.write((s + "\n").data(using: .utf8)!)
}

@available(macOS 13.0, *)
final class Tap: NSObject, SCStreamOutput, SCStreamDelegate {
    var stream: SCStream?
    let out = FileHandle.standardOutput
    let queue = DispatchQueue(label: "sysaudio.audio")

    func start(rate: Int) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first else {
            throw NSError(domain: "sysaudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "aucun écran"])
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let cfg = SCStreamConfiguration()
        cfg.capturesAudio = true
        cfg.excludesCurrentProcessAudio = true
        cfg.sampleRate = rate
        cfg.channelCount = 1
        cfg.width = 2
        cfg.height = 2
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        cfg.queueDepth = 5
        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
        try await s.startCapture()
        stream = s
        logErr("READY")
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sb.isValid else { return }
        var needed = 0
        CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sb, bufferListSizeNeededOut: &needed, bufferListOut: nil, bufferListSize: 0,
            blockBufferAllocator: nil, blockBufferMemoryAllocator: nil, flags: 0, blockBufferOut: nil)
        guard needed > 0 else { return }
        let raw = UnsafeMutableRawPointer.allocate(byteCount: needed, alignment: 16)
        defer { raw.deallocate() }
        let ablPtr = raw.bindMemory(to: AudioBufferList.self, capacity: 1)
        var block: CMBlockBuffer?
        let st = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sb, bufferListSizeNeededOut: nil, bufferListOut: ablPtr, bufferListSize: needed,
            blockBufferAllocator: nil, blockBufferMemoryAllocator: nil,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, blockBufferOut: &block)
        guard st == noErr else { return }
        let abl = UnsafeMutableAudioBufferListPointer(ablPtr)
        guard abl.count > 0, let first = abl[0].mData else { return }
        let frames = Int(abl[0].mDataByteSize) / MemoryLayout<Float>.size
        if frames == 0 { return }
        if abl.count == 1 {
            out.write(Data(bytes: first, count: frames * MemoryLayout<Float>.size))
            return
        }
        // plusieurs canaux séparés : on fait la moyenne en mono
        var mono = [Float](repeating: 0, count: frames)
        let n = Float(abl.count)
        for b in abl {
            guard let p = b.mData else { continue }
            let f = p.bindMemory(to: Float.self, capacity: frames)
            for i in 0..<frames { mono[i] += f[i] / n }
        }
        mono.withUnsafeBufferPointer { bp in
            out.write(Data(buffer: bp))
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        logErr("ERR " + error.localizedDescription)
        exit(2)
    }
}

signal(SIGPIPE, SIG_DFL)
signal(SIGTERM) { _ in exit(0) }

if #available(macOS 13.0, *) {
    let rate = Int(CommandLine.arguments.dropFirst().first ?? "48000") ?? 48000
    let tap = Tap()
    Task {
        do { try await tap.start(rate: rate) }
        catch { logErr("ERR " + error.localizedDescription); exit(1) }
    }
    withExtendedLifetime(tap) { RunLoop.main.run() }
} else {
    logErr("ERR macOS 13 ou plus récent est nécessaire pour capter le son du Mac")
    exit(3)
}
