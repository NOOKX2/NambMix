// nambmix-tap: captures all system audio with a Core Audio process tap that mutes the
// original output while tapped, and streams interleaved stereo Float32 PCM to stdout.
//
// Usage: nambmix-tap --exclude-pid <pid> [--exclude-pid <pid> ...]
// stderr carries JSON status lines: {"event":"ready","sampleRate":48000} / {"event":"error",...}
import AudioToolbox
import CoreAudio
import Foundation

setvbuf(stderr, nil, _IONBF, 0)

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let line = String(data: data, encoding: .utf8) {
        FileHandle.standardError.write((line + "\n").data(using: .utf8)!)
    }
}

func fail(_ message: String) -> Never {
    emit(["event": "error", "message": message])
    exit(1)
}

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                               mElement: kAudioObjectPropertyElementMain)
}

func processObject(pid: pid_t) -> AudioObjectID? {
    var addr = address(kAudioHardwarePropertyTranslatePIDToProcessObject)
    var p = pid
    var obj = AudioObjectID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    let st = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr,
                                        UInt32(MemoryLayout<pid_t>.size), &p, &size, &obj)
    return st == noErr && obj != kAudioObjectUnknown ? obj : nil
}

func defaultOutputDevice() -> AudioDeviceID? {
    var addr = address(kAudioHardwarePropertyDefaultSystemOutputDevice)
    var id = AudioDeviceID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    let st = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &id)
    return st == noErr && id != kAudioObjectUnknown ? id : nil
}

func deviceUID(_ id: AudioDeviceID) -> String? {
    var addr = address(kAudioDevicePropertyDeviceUID)
    var value: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &value) == noErr, let v = value else { return nil }
    return v.takeRetainedValue() as String
}

func nominalRate(_ id: AudioObjectID) -> Double {
    var addr = address(kAudioDevicePropertyNominalSampleRate)
    var rate: Float64 = 0
    var size = UInt32(MemoryLayout<Float64>.size)
    AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &rate)
    return rate
}

// ---------------- Lock-free SPSC ring buffer (IO thread -> writer thread) ----------------

final class Ring {
    let capacity: Int
    let buf: UnsafeMutablePointer<Float>
    var writePos = 0   // only touched by producer
    var readPos = 0    // only touched by consumer
    private let lock = NSLock()

    init(capacity: Int) {
        self.capacity = capacity
        buf = .allocate(capacity: capacity)
        buf.initialize(repeating: 0, count: capacity)
    }

    func available() -> Int {
        lock.lock(); defer { lock.unlock() }
        return (writePos - readPos + capacity) % capacity
    }

    func push(_ src: UnsafePointer<Float>, _ count: Int) {
        lock.lock()
        let w = writePos
        let r = readPos
        lock.unlock()
        let free = capacity - 1 - (w - r + capacity) % capacity
        let n = min(count, free)
        var pos = w
        for i in 0..<n {
            buf[pos] = src[i]
            pos += 1
            if pos == capacity { pos = 0 }
        }
        lock.lock(); writePos = pos; lock.unlock()
    }

    func pop(into dst: UnsafeMutablePointer<Float>, max: Int) -> Int {
        let n = min(available(), max)
        lock.lock(); var pos = readPos; lock.unlock()
        for i in 0..<n {
            dst[i] = buf[pos]
            pos += 1
            if pos == capacity { pos = 0 }
        }
        lock.lock(); readPos = pos; lock.unlock()
        return n
    }
}

// ---------------- Arguments ----------------

var excludePIDs: [pid_t] = [ProcessInfo.processInfo.processIdentifier]
var args = CommandLine.arguments.dropFirst().makeIterator()
while let a = args.next() {
    if a == "--exclude-pid", let v = args.next(), let pid = pid_t(v) { excludePIDs.append(pid) }
}

// Chromium's audio output process only becomes a Core Audio client once it plays; wait briefly for it.
let selfPID = ProcessInfo.processInfo.processIdentifier
var excludeObjects: [AudioObjectID] = []
for attempt in 0..<20 {
    excludeObjects = excludePIDs.compactMap { processObject(pid: $0) }
    let foundParent = excludePIDs.contains { $0 != selfPID && processObject(pid: $0) != nil }
    if foundParent || excludePIDs.count == 1 || attempt == 19 { break }
    usleep(100_000)
}

// ---------------- System audio recording permission (TCC) ----------------

func ensureAudioCapturePermission() {
    guard let handle = dlopen("/System/Library/PrivateFrameworks/TCC.framework/Versions/A/TCC", RTLD_NOW),
          let preSym = dlsym(handle, "TCCAccessPreflight"),
          let reqSym = dlsym(handle, "TCCAccessRequest") else { return }
    typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
    typealias Request = @convention(c) (CFString, CFDictionary?, @escaping @convention(block) (Bool) -> Void) -> Void
    let preflight = unsafeBitCast(preSym, to: Preflight.self)
    let request = unsafeBitCast(reqSym, to: Request.self)
    let service = "kTCCServiceAudioCapture" as CFString
    let status = preflight(service, nil)
    if status == 0 { return }
    emit(["event": "permission", "state": status == 1 ? "denied" : "prompt"])
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    request(service, nil) { ok in granted = ok; sem.signal() }
    _ = sem.wait(timeout: .now() + 120)
    if !granted {
        fail("ยังไม่ได้รับอนุญาตให้บันทึกเสียงระบบ: เปิด System Settings → Privacy & Security → Screen & System Audio Recording แล้วอนุญาต NambMix (หัวข้อ System Audio Recording Only)")
    }
}

ensureAudioCapturePermission()

// ---------------- Tap + aggregate device ----------------

let tapDesc = CATapDescription(stereoGlobalTapButExcludeProcesses: excludeObjects)
tapDesc.uuid = UUID()
tapDesc.name = "NambMix System Tap"
tapDesc.isPrivate = true
tapDesc.muteBehavior = .mutedWhenTapped

var tapID = AudioObjectID(kAudioObjectUnknown)
var st = AudioHardwareCreateProcessTap(tapDesc, &tapID)
if st != noErr { fail("AudioHardwareCreateProcessTap failed (\(st)). Allow NambMix under System Settings → Privacy & Security → Screen & System Audio Recording.") }

guard let outDev = defaultOutputDevice(), let outUID = deviceUID(outDev) else { fail("No output device") }

let aggDesc: [String: Any] = [
    kAudioAggregateDeviceNameKey: "NambMix Tap",
    kAudioAggregateDeviceUIDKey: "NambMix-Tap-" + UUID().uuidString,
    kAudioAggregateDeviceMainSubDeviceKey: outUID,
    kAudioAggregateDeviceIsPrivateKey: true,
    kAudioAggregateDeviceIsStackedKey: false,
    kAudioAggregateDeviceTapAutoStartKey: true,
    kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outUID]],
    kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true,
                                       kAudioSubTapUIDKey: tapDesc.uuid.uuidString]],
]

var aggID = AudioObjectID(kAudioObjectUnknown)
st = AudioHardwareCreateAggregateDevice(aggDesc as CFDictionary, &aggID)
if st != noErr {
    AudioHardwareDestroyProcessTap(tapID)
    fail("AudioHardwareCreateAggregateDevice failed (\(st))")
}

func cleanup() {
    AudioHardwareDestroyAggregateDevice(aggID)
    AudioHardwareDestroyProcessTap(tapID)
}

let rate = nominalRate(aggID) > 0 ? nominalRate(aggID) : 48000
let ring = Ring(capacity: Int(rate) * 2 * 2) // 2 seconds stereo
let scratch = UnsafeMutablePointer<Float>.allocate(capacity: 32768)

var loggedFirst = false
var callbackCount = 0
let ioQueue = DispatchQueue(label: "nambmix.tap.io", qos: .userInteractive)
var procID: AudioDeviceIOProcID?
st = AudioDeviceCreateIOProcIDWithBlock(&procID, aggID, ioQueue) { _, inData, _, _, _ in
    callbackCount += 1
    let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inData))
    if !loggedFirst && ProcessInfo.processInfo.environment["NAMBMIX_TAP_DEBUG"] != nil {
        loggedFirst = true
        let desc = list.map { "\($0.mNumberChannels)ch/\($0.mDataByteSize)B/\($0.mData == nil ? "nil" : "ok")" }
        emit(["event": "debug", "buffers": desc])
    }
    guard list.count > 0 else { return }
    // Tap streams come after any hardware input streams: use the last buffer(s).
    let last = list[list.count - 1]
    guard let data = last.mData?.assumingMemoryBound(to: Float.self) else { return }
    let ch = Int(last.mNumberChannels)
    if ch == 2 {
        ring.push(data, Int(last.mDataByteSize) / MemoryLayout<Float>.size)
    } else if ch == 1 && list.count >= 2,
              let l = list[list.count - 2].mData?.assumingMemoryBound(to: Float.self) {
        let frames = min(Int(last.mDataByteSize) / 4, 16384)
        for i in 0..<frames { scratch[i * 2] = l[i]; scratch[i * 2 + 1] = data[i] }
        ring.push(scratch, frames * 2)
    } else if ch == 1 {
        let frames = min(Int(last.mDataByteSize) / 4, 16384)
        for i in 0..<frames { scratch[i * 2] = data[i]; scratch[i * 2 + 1] = data[i] }
        ring.push(scratch, frames * 2)
    } else if ch > 2 {
        let frames = min(Int(last.mDataByteSize) / (4 * ch), 16384)
        for i in 0..<frames { scratch[i * 2] = data[i * ch]; scratch[i * 2 + 1] = data[i * ch + 1] }
        ring.push(scratch, frames * 2)
    }
}
if st != noErr { cleanup(); fail("AudioDeviceCreateIOProcIDWithBlock failed (\(st))") }

st = AudioDeviceStart(aggID, procID)
if st != noErr { cleanup(); fail("AudioDeviceStart failed (\(st))") }

emit(["event": "ready", "sampleRate": rate, "excluded": excludeObjects.count])

if ProcessInfo.processInfo.environment["NAMBMIX_TAP_DEBUG"] != nil {
    let t = DispatchSource.makeTimerSource(queue: .main)
    t.schedule(deadline: .now() + 1, repeating: 1)
    t.setEventHandler { emit(["event": "debug", "callbacks": callbackCount, "ring": ring.available()]) }
    t.resume()
    _ = Unmanaged.passRetained(t)
}

// Restart (exit) when the default output device changes; the parent respawns us.
var defAddr = address(kAudioHardwarePropertyDefaultSystemOutputDevice)
AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &defAddr, DispatchQueue.main) { _, _ in
    emit(["event": "device-changed"])
    cleanup()
    exit(2)
}

for sig in [SIGTERM, SIGINT, SIGPIPE, SIGHUP] {
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    src.setEventHandler { cleanup(); exit(0) }
    src.resume()
    _ = Unmanaged.passRetained(src)
}

// Exit when the parent closes stdin.
DispatchQueue.global().async {
    while FileHandle.standardInput.availableData.count > 0 {}
    DispatchQueue.main.async { cleanup(); exit(0) }
}

// Writer thread: drain ring to stdout in ~5 ms chunks.
let writer = Thread {
    let out = UnsafeMutablePointer<Float>.allocate(capacity: 16384)
    while true {
        let n = ring.pop(into: out, max: 16384)
        if n > 0 {
            var offset = 0
            let bytes = n * MemoryLayout<Float>.size
            let raw = UnsafeRawPointer(out)
            while offset < bytes {
                let w = write(STDOUT_FILENO, raw + offset, bytes - offset)
                if w <= 0 { DispatchQueue.main.async { cleanup(); exit(0) }; return }
                offset += w
            }
        } else {
            usleep(3000)
        }
    }
}
writer.qualityOfService = .userInteractive
writer.start()

dispatchMain()
