// Narrow privileged service: manages SleepDisabled 0/1 and display sleep on lid closure.
// It never executes a shell, accepts commands/paths, or loads user configuration.
import Foundation
import Darwin
import IOKit.ps
import IOKit

struct HelperError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

protocol SleepBackend {
    func read() throws -> Int
    func set(_ value: Int) throws
}

struct SystemSleep: SleepBackend {
    func pmset(_ arguments: [String]) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/pmset")
        process.arguments = arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw HelperError("pmset failed: \(String(decoding: data, as: UTF8.self))") }
        return String(decoding: data, as: UTF8.self)
    }
    func read() throws -> Int {
        for line in try pmset(["-g"]).split(separator: "\n") {
            let fields = line.split(whereSeparator: { $0.isWhitespace })
            if fields.first == "SleepDisabled", fields.count == 2, let value = Int(fields[1]), value == 0 || value == 1 { return value }
        }
        throw HelperError("This macOS version does not expose SleepDisabled")
    }
    func set(_ value: Int) throws {
        guard value == 0 || value == 1 else { throw HelperError("Invalid sleep value") }
        _ = try pmset(["-a", "disablesleep", String(value)])
        guard try read() == value else { throw HelperError("macOS did not apply the requested sleep setting") }
    }
}

protocol LidDisplayBackend {
    func lidClosed() -> Bool?
    func sleepDisplay() throws
}

struct SystemLidDisplay: LidDisplayBackend {
    func lidClosed() -> Bool? {
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
        guard service != 0 else { return nil }
        defer { IOObjectRelease(service) }
        return IORegistryEntryCreateCFProperty(service, "AppleClamshellState" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? Bool
    }
    func sleepDisplay() throws { _ = try SystemSleep().pmset(["displaysleepnow"]) }
}

final class LidDisplayPolicy {
    let backend: LidDisplayBackend
    var nextAttempt: TimeInterval = 0
    var lastError: String?
    init(backend: LidDisplayBackend) { self.backend = backend }
    func update(protected: Bool, now: TimeInterval) {
        // An open lid retains normal display behavior. Unknown sensor readings
        // never blank the screen. Do not change display timers or brightness.
        guard protected, backend.lidClosed() == true else { nextAttempt = 0; lastError = nil; return }
        guard now >= nextAttempt else { return }
        do {
            try backend.sleepDisplay()
            lastError = nil
            // Reassert if automation or an attached device wakes the display
            // while the lid remains closed. System-sleep protection stays intact.
            nextAttempt = now + 10
        } catch {
            lastError = String(describing: error)
            nextAttempt = now + 2
        }
    }
}

final class Leases {
    let backend: SleepBackend
    let recoveryURL: URL
    var tokens: [String: TimeInterval] = [:]
    var previous: Int?
    let duration: TimeInterval = 45
    init(backend: SleepBackend, recoveryURL: URL) {
        self.backend = backend
        self.recoveryURL = recoveryURL
    }
    func recover() throws {
        if FileManager.default.fileExists(atPath: recoveryURL.path) {
            let data = try Data(contentsOf: recoveryURL)
            guard let record = try JSONSerialization.jsonObject(with: data) as? [String: Int], let value = record["previous"], value == 0 || value == 1 else {
                throw HelperError("Invalid recovery record; refusing to change sleep settings")
            }
            previous = value
            try restore()
        }
    }
    func restore() throws {
        guard let value = previous else { return }
        try backend.set(value)
        try FileManager.default.removeItem(at: recoveryURL)
        previous = nil
    }
    func expire(now: TimeInterval) throws {
        tokens = tokens.filter { $0.value > now }
        if tokens.isEmpty { try restore() }
    }
    func acquire(now: TimeInterval) throws -> String {
        try expire(now: now)
        guard tokens.count < 32 else { throw HelperError("Too many active autopilot sessions") }
        if previous == nil {
            let value = try backend.read()
            let data = try JSONSerialization.data(withJSONObject: ["previous": value])
            try data.write(to: recoveryURL, options: .atomic)
            chmod(recoveryURL.path, 0o600)
            previous = value
            do { try backend.set(1) } catch { try? restore(); throw error }
        }
        guard try backend.read() == 1 else { throw HelperError("Sleep override was removed by another app") }
        let token = UUID().uuidString
        tokens[token] = now + duration
        return token
    }
    func renew(_ token: String, now: TimeInterval) throws {
        try expire(now: now)
        guard tokens[token] != nil else { throw HelperError("Power lease expired; enable autopilot again") }
        guard try backend.read() == 1 else { throw HelperError("Another app changed the sleep setting; autopilot must stop") }
        tokens[token] = now + duration
    }
    func release(_ token: String) throws {
        guard tokens.removeValue(forKey: token) != nil else { throw HelperError("Unknown power lease") }
        if tokens.isEmpty { try restore() }
    }
}

// One user-wide manual override, independent of short-lived autopilot leases.
// Held by the service itself so quitting Morpheus does not cancel the timer.
final class AwakeOverride {
    let leases: Leases
    var token: String?
    var deadline: TimeInterval?
    init(leases: Leases) { self.leases = leases }
    func refresh() {
        if let token = token, leases.tokens[token] == nil { self.token = nil; deadline = nil }
    }
    func start(seconds: TimeInterval?, now: TimeInterval) throws {
        if let seconds = seconds, !seconds.isFinite || seconds <= 0 || seconds > 30 * 86400 {
            throw HelperError("Duration must be positive and at most 30 days")
        }
        refresh()
        let active: String
        if let existing = token {
            guard try leases.backend.read() == 1 else { throw HelperError("Closed-lid protection was changed by another app") }
            active = existing
        } else { active = try leases.acquire(now: now) }
        deadline = seconds.map { now + $0 }
        leases.tokens[active] = deadline ?? TimeInterval.greatestFiniteMagnitude
        token = active
    }
    func stop() throws {
        refresh()
        if let active = token { try leases.release(active) }
        token = nil
        deadline = nil
    }
    func status(now: TimeInterval) throws -> [String: Any] {
        refresh()
        return ["ok": true, "enabled": token != nil, "until": deadline.map { $0 as Any } ?? NSNull(),
                "remainingSeconds": deadline.map { max(0, $0 - now) as Any } ?? NSNull(),
                "otherLeases": leases.tokens.count - (token == nil ? 0 : 1), "sleepDisabled": try leases.backend.read()]
    }
}

func powerBlocker() -> String? {
    if ProcessInfo.processInfo.thermalState == .critical { return "Mac is at critical thermal pressure" }
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
          let sources = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return nil }
    for source in sources {
        guard let description = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
              description[kIOPSPowerSourceStateKey] as? String == kIOPSBatteryPowerValue,
              let current = description[kIOPSCurrentCapacityKey] as? Int,
              let maximum = description[kIOPSMaxCapacityKey] as? Int, maximum > 0 else { continue }
        if current * 100 / maximum <= 15 { return "Battery is at or below 15%; connect power before enabling closed-lid autopilot" }
    }
    return nil
}

func selfTest() throws {
    final class Fake: SleepBackend {
        var value = 0
        var failSet = false
        func read() -> Int { value }
        func set(_ value: Int) throws { if failSet { throw HelperError("mock failure") }; self.value = value }
    }
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let file = directory.appendingPathComponent("recovery.json")
    let backend = Fake()
    let leases = Leases(backend: backend, recoveryURL: file)
    let first = try leases.acquire(now: 0)
    let second = try leases.acquire(now: 0)
    guard backend.value == 1 else { throw HelperError("Acquire did not disable sleep") }
    try leases.release(first)
    guard backend.value == 1 else { throw HelperError("Releasing one session stopped another") }
    try leases.renew(second, now: 20)
    try leases.expire(now: 46)
    guard backend.value == 1 else { throw HelperError("Renewal was not honored") }
    try leases.expire(now: 66)
    guard backend.value == 0 else { throw HelperError("Expired lease did not restore sleep") }
    _ = try leases.acquire(now: 100)
    let restarted = Leases(backend: backend, recoveryURL: file)
    try restarted.recover()
    guard backend.value == 0 else { throw HelperError("Crash recovery failed") }
    backend.value = 1
    let preexisting = Leases(backend: backend, recoveryURL: file)
    let token = try preexisting.acquire(now: 200)
    try preexisting.release(token)
    guard backend.value == 1 else { throw HelperError("Preexisting sleep setting was changed") }
    backend.value = 0
    backend.failSet = true
    let failed = Leases(backend: backend, recoveryURL: file)
    do { _ = try failed.acquire(now: 300); throw HelperError("Expected failure") }
    catch { guard failed.tokens.isEmpty else { throw HelperError("Failed acquisition created a lease") } }
    backend.failSet = false
    try failed.recover()
    let independent = Leases(backend: backend, recoveryURL: file)
    let awake = AwakeOverride(leases: independent)
    try awake.start(seconds: nil, now: 400)
    try independent.expire(now: 100000)
    guard backend.value == 1, awake.token != nil else { throw HelperError("Indefinite awake expired") }
    let completedAutomatic = try independent.acquire(now: 100000)
    try independent.release(completedAutomatic)
    guard backend.value == 1, awake.token != nil else { throw HelperError("Autopilot completion cancelled manual awake") }
    let automatic = try independent.acquire(now: 100000)
    try awake.stop()
    guard backend.value == 1, independent.tokens.count == 1 else { throw HelperError("Awake off cancelled autopilot protection") }
    try independent.release(automatic)
    guard backend.value == 0 else { throw HelperError("Last protection did not restore sleep") }
    try awake.start(seconds: 7200, now: 200000)
    try independent.expire(now: 207199)
    guard backend.value == 1 else { throw HelperError("Awake timer ended early") }
    try independent.expire(now: 207200)
    awake.refresh()
    guard backend.value == 0, awake.token == nil else { throw HelperError("Awake timer failed to end") }
    try awake.start(seconds: nil, now: 300000)
    try awake.start(seconds: 60, now: 300001)
    guard independent.tokens.count == 1 else { throw HelperError("Replacing timer leaked a lease") }
    try independent.expire(now: 300061)
    guard backend.value == 0 else { throw HelperError("Replacing indefinite awake with timer failed") }
    do { try awake.start(seconds: -1, now: 400000); throw HelperError("Accepted invalid duration") }
    catch { guard backend.value == 0 else { throw HelperError("Invalid timer changed sleep settings") } }
    final class FakeDisplay: LidDisplayBackend {
        var closed: Bool? = false
        var sleeps = 0
        var fail = false
        func lidClosed() -> Bool? { closed }
        func sleepDisplay() throws { if fail { throw HelperError("mock display failure") }; sleeps += 1 }
    }
    let display = FakeDisplay()
    let policy = LidDisplayPolicy(backend: display)
    policy.update(protected: true, now: 0)
    guard display.sleeps == 0 else { throw HelperError("Open-lid display was forced off") }
    display.closed = true
    policy.update(protected: false, now: 1)
    guard display.sleeps == 0 else { throw HelperError("Inactive protection changed display") }
    policy.update(protected: true, now: 2)
    guard display.sleeps == 1 else { throw HelperError("Lid closure did not turn display off") }
    policy.update(protected: true, now: 3)
    guard display.sleeps == 1 else { throw HelperError("Display sleep was not throttled") }
    policy.update(protected: true, now: 12)
    guard display.sleeps == 2 else { throw HelperError("Closed-lid display wake was not corrected") }
    display.closed = false
    policy.update(protected: true, now: 13)
    display.closed = true
    display.fail = true
    policy.update(protected: true, now: 14)
    guard policy.lastError != nil else { throw HelperError("Display failure was hidden") }
    display.fail = false
    policy.update(protected: true, now: 16)
    guard display.sleeps == 3, policy.lastError == nil else { throw HelperError("Display retry failed") }
    display.closed = nil
    policy.update(protected: true, now: 30)
    guard display.sleeps == 3 else { throw HelperError("Unknown lid sensor blanked display") }
    print("PASS: leases, timers, independent protection, lid-close display sleep, open-lid behavior, throttling, and retries")
}

var shuttingDown = false

func serve(authorizedUID: uid_t) throws {
    guard geteuid() == 0 else { throw HelperError("Power helper must be installed by /autopilot setup") }
    let leases = Leases(backend: SystemSleep(), recoveryURL: URL(fileURLWithPath: "/var/db/com.morpheus.power-helper.json"))
    // Restore interrupted overrides before accepting any requests, including after reboot.
    try leases.recover()
    let awake = AwakeOverride(leases: leases)
    let display = LidDisplayPolicy(backend: SystemLidDisplay())
    let socketPath = "/var/run/com.morpheus.power-helper.sock"
    let listener = socket(AF_UNIX, SOCK_STREAM, 0)
    guard listener >= 0 else { throw HelperError("Could not create local socket") }
    defer { close(listener); unlink(socketPath); try? leases.restore() }
    unlink(socketPath)
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    let pathBytes = Array(socketPath.utf8CString)
    withUnsafeMutableBytes(of: &address.sun_path) { bytes in bytes.copyBytes(from: pathBytes.map { UInt8(bitPattern: $0) }) }
    let bound = withUnsafePointer(to: &address) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    guard bound == 0, chmod(socketPath, 0o666) == 0, listen(listener, 16) == 0 else { throw HelperError("Could not bind power-helper socket") }
    _ = fcntl(listener, F_SETFL, O_NONBLOCK)
    signal(SIGPIPE, SIG_IGN)
    signal(SIGINT) { _ in shuttingDown = true }
    signal(SIGTERM) { _ in shuttingDown = true }
    while !shuttingDown {
        let now = Date().timeIntervalSince1970
        try leases.expire(now: now)
        awake.refresh()
        if !leases.tokens.isEmpty, powerBlocker() != nil {
            leases.tokens.removeAll()
            try leases.restore()
            awake.refresh()
        }
        display.update(protected: !leases.tokens.isEmpty, now: now)
        let client = accept(listener, nil, nil)
        if client < 0 { Thread.sleep(forTimeInterval: 0.2); continue }
        defer { close(client) }
        // Darwin can inherit O_NONBLOCK from the listener. Wait for the client's
        // request instead of treating a not-yet-delivered write as EOF.
        _ = fcntl(client, F_SETFL, 0)
        var peerUID: uid_t = 0
        var peerGID: gid_t = 0
        guard getpeereid(client, &peerUID, &peerGID) == 0, peerUID == authorizedUID else { continue }
        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        _ = setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var request = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while request.count < 4096 && !request.contains(10) {
            let count = read(client, &buffer, buffer.count)
            if count <= 0 { break }
            request.append(contentsOf: buffer.prefix(count))
        }
        var response: [String: Any]
        do {
            guard request.count < 4096, let body = try JSONSerialization.jsonObject(with: request) as? [String: Any], let action = body["action"] as? String else { throw HelperError("Invalid request") }
            switch action {
            case "status": response = ["ok": true, "version": 4, "sleepDisabled": try leases.backend.read(), "leases": leases.tokens.count,
                                        "lidClosed": SystemLidDisplay().lidClosed().map { $0 as Any } ?? NSNull(), "displayError": display.lastError.map { $0 as Any } ?? NSNull()]
            case "awake.status": response = try awake.status(now: now)
            case "awake.start":
                if let blocker = powerBlocker() { throw HelperError(blocker) }
                let seconds: TimeInterval?
                if let value = body["seconds"], !(value is NSNull) {
                    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { throw HelperError("Invalid duration") }
                    seconds = number.doubleValue
                } else { seconds = nil }
                try awake.start(seconds: seconds, now: now)
                response = try awake.status(now: now)
            case "awake.stop":
                try awake.stop()
                response = try awake.status(now: now)
            case "acquire":
                if let blocker = powerBlocker() { throw HelperError(blocker) }
                response = ["ok": true, "version": 4, "token": try leases.acquire(now: now), "sleepDisabled": 1, "expiresIn": leases.duration]
            case "renew":
                guard let token = body["token"] as? String else { throw HelperError("Missing lease token") }
                try leases.renew(token, now: now)
                response = ["ok": true, "sleepDisabled": 1]
            case "release":
                guard let token = body["token"] as? String else { throw HelperError("Missing lease token") }
                try leases.release(token)
                response = ["ok": true]
            default: throw HelperError("Unsupported action")
            }
        } catch { response = ["ok": false, "error": String(describing: error)] }
        var data = try JSONSerialization.data(withJSONObject: response)
        data.append(10)
        _ = data.withUnsafeBytes { write(client, $0.baseAddress, $0.count) }
    }
}

do {
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["--self-test"] { try selfTest() }
    else if args.count == 2, args[0] == "--uid", let uid = uid_t(args[1]), uid >= 501 { try serve(authorizedUID: uid) }
    else { throw HelperError("usage: morpheus-power-helper --uid <user-id> | --self-test") }
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
