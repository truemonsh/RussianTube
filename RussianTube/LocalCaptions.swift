import SwiftUI
import Translation

final class LocalCaptions: ObservableObject {
    struct Frame {
        let epoch: String
        let sequence: Int
        let text: String
    }
    private struct Cue {
        let frame: Frame
        let receivedAt: TimeInterval
    }

    enum Stage: String {
        case waiting = "Ожидает английскую реплику"
        case captured = "Английская реплика получена"
        case preparing = "Apple готовит перевод с английского на русский"
        case translating = "Apple переводит английскую реплику"
        case restarting = "Перезапускаем перевод после задержки"
        case stalled = "Перевод Apple не ответил после перезапуска"
        case late = "Реплика переведена с задержкой и пропущена"
        case cueRetry = "Не удалось перевести реплику. Продолжаем со следующей."
        case translated = "Перевод Apple получен"
        case displayed = "Плеер принял русскую реплику"
        case missed = "Плеер не показал русскую реплику"
        case bridgeError = "Не удалось передать перевод плееру"
    }

    @Published private(set) var rendered: Frame?
    @Published private(set) var stage: Stage = .waiting
    @Published private(set) var failed = false
    @Published private(set) var restartRevision = 0
    @Published private(set) var manualRestartRevision = 0
    private var lastManualRestart = -Double.infinity
    private enum EnginePhase { case idle, preparing, ready, translating }
    private var enginePhase: EnginePhase = .idle
    private var watchdog: Task<Void, Never>?
    private var restartSpent = false
    private let watchdogDelay: UInt64
    private let preparationDelay: UInt64
    private let watchdogFreshness: TimeInterval

    init(watchdogDelay: UInt64 = 10_000_000_000, preparationDelay: UInt64 = 30_000_000_000,
         watchdogFreshness: TimeInterval = 5) {
        self.watchdogDelay = watchdogDelay
        self.preparationDelay = preparationDelay
        self.watchdogFreshness = watchdogFreshness
    }
    private var epoch: String?
    private var highestReceived = 0
    private var highestPublished = 0
    private var highestAcknowledged = 0
    private var latest: Cue?
    private var sink: AsyncStream<Cue>.Continuation?
    private var streamID: UUID?

    func receive(epoch sourceEpoch: String, sequence: Int, text: String) {
        guard !sourceEpoch.isEmpty, sourceEpoch.count < 90, sequence > 0,
              !text.isEmpty, text.count <= 420 else { return }
        if epoch != sourceEpoch {
            clearPlayback()
            epoch = sourceEpoch
        }
        guard sequence > highestReceived else { return }
        highestReceived = sequence
        let frame = Frame(epoch: sourceEpoch, sequence: sequence, text: text)
        let cue = Cue(frame: frame, receivedAt: ProcessInfo.processInfo.systemUptime)
        latest = cue
        if stage == .waiting { stage = enginePhase == .preparing ? .preparing : .captured }
        sink?.yield(cue)
        watchForStall()
    }

    private func watchForStall() {
        guard watchdog == nil, !failed, stage != .stalled, let playback = epoch else { return }
        let delay = enginePhase == .preparing ? preparationDelay : watchdogDelay
        watchdog = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: delay) } catch { return }
            guard let self, self.epoch == playback else { return }
            self.watchdog = nil
            guard !self.failed, let latest = self.latest,
                  ProcessInfo.processInfo.systemUptime - latest.receivedAt <= self.watchdogFreshness,
                  latest.frame.sequence > self.highestPublished else { return }
            if self.restartSpent {
                self.stage = .stalled
                return
            }
            self.restartSpent = true
            self.stopEngine()
            self.stage = .restarting
            self.restartRevision += 1
            self.watchForStall()
        }
    }

    private func stopEngine() {
        watchdog?.cancel()
        watchdog = nil
        sink?.finish()
        sink = nil
        streamID = nil
        enginePhase = .idle
    }

    func invalidate(epoch sourceEpoch: String) {
        guard epoch == sourceEpoch else { return }
        clearPlayback()
    }

    func acknowledge(_ frame: Frame, accepted: Bool, bridgeFailed: Bool) {
        guard epoch == frame.epoch, frame.sequence > highestAcknowledged else { return }
        highestAcknowledged = frame.sequence
        let updated: Stage = bridgeFailed ? .bridgeError : (accepted ? .displayed : .missed)
        if stage != updated { stage = updated }
    }

    @available(iOS 18.0, *)
    @MainActor func run(_ session: TranslationSession, revision: Int) async {
        guard revision == restartRevision else { return }
        await run(prepare: { try await session.prepareTranslation() },
                  translate: { try await session.translate($0).targetText })
    }

    @MainActor func run(prepare: () async throws -> Void,
                        translate: (String) async throws -> String) async {
        let id = UUID()
        let stream = AsyncStream<Cue>(bufferingPolicy: .bufferingNewest(1)) { continuation in
            sink?.finish()
            streamID = id
            sink = continuation
            if let latest { continuation.yield(latest) }
        }
        defer {
            if streamID == id {
                stopEngine()
                watchForStall()
            }
        }
        var cache: [String: String] = [:]
        do {
            enginePhase = .preparing
            watchdog?.cancel()
            watchdog = nil
            if latest != nil { stage = .preparing; watchForStall() }
            try await prepare()
            guard !Task.isCancelled, streamID == id else { return }
            enginePhase = .ready
            failed = false
            watchdog?.cancel()
            watchdog = nil
            if latest != nil { stage = .captured; watchForStall() }
            for await cue in stream {
                guard !Task.isCancelled, streamID == id else { return }
                let frame = cue.frame
                let maxAge: TimeInterval = 4
                guard epoch == frame.epoch, frame.sequence > highestPublished,
                      ProcessInfo.processInfo.systemUptime - cue.receivedAt <= maxAge else { continue }
                let result: String
                if let cached = cache[frame.text] {
                    result = cached
                } else {
                    do {
                        enginePhase = .translating
                        if stage != .displayed && stage != .translated { stage = .translating }
                        result = try await translate(frame.text)
                    } catch {
                        guard !Task.isCancelled, streamID == id else { return }
                        enginePhase = .ready
                        if epoch == frame.epoch { stage = .cueRetry }
                        continue
                    }
                    if cache.count >= 100 { cache.removeAll(keepingCapacity: true) }
                    cache[frame.text] = result
                }
                guard !Task.isCancelled, streamID == id else { return }
                enginePhase = .ready
                guard epoch == frame.epoch, frame.sequence > highestPublished else { continue }
                guard ProcessInfo.processInfo.systemUptime - cue.receivedAt <= maxAge else {
                    if stage != .displayed { stage = .late }
                    continue
                }
                watchdog?.cancel()
                watchdog = nil
                highestPublished = frame.sequence
                if stage != .displayed && stage != .translated { stage = .translated }
                rendered = Frame(epoch: frame.epoch, sequence: frame.sequence, text: result)
                if highestReceived > frame.sequence { watchForStall() }
            }
        } catch {
            if !Task.isCancelled, streamID == id { failed = true }
        }
    }

    private func clearPlayback() {
        watchdog?.cancel()
        watchdog = nil
        epoch = nil
        highestReceived = 0
        highestPublished = 0
        highestAcknowledged = 0
        latest = nil
        if rendered != nil { rendered = nil }
        if stage != .waiting { stage = .waiting }
    }

    @MainActor func restartForVideo() {
        stopEngine()
        clearPlayback()
        failed = false
        restartSpent = false
        restartRevision += 1
    }

    @MainActor func restartManually() {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastManualRestart >= 0.8 else { return }
        lastManualRestart = now
        restartForVideo()
        manualRestartRevision += 1
    }

    @MainActor func clearForNavigation() {
        clearPlayback()
    }

    func reset() {
        stopEngine()
        clearPlayback()
        failed = false
        restartSpent = false
    }
}

@available(iOS 18.0, *)
struct CaptionTranslationTask: ViewModifier {
    let enabled: Bool
    @ObservedObject var captions: LocalCaptions
    @State private var configuration: TranslationSession.Configuration?

    func body(content: Content) -> some View {
        let revision = captions.restartRevision
        return content
            .translationTask(configuration) { session in
                await captions.run(session, revision: revision)
            }
            .onChange(of: revision) { _, _ in
                if enabled { configuration?.invalidate() }
            }
            .onChange(of: enabled, initial: true) { _, value in
                configuration = value ? .init(source: .init(identifier: "en"),
                                               target: .init(identifier: "ru")) : nil
            }
    }
}
