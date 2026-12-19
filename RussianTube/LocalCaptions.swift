import Foundation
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

    enum ShortsCapture: String {
        case notConnected = "Ожидает ответа плеера"
        case noPlayer = "Не найден активный плеер"
        case playerBusy = "Плеер ещё не готов"
        case awaitingRoute = "Ожидает подтверждения нового ролика"
        case noSource = "Плеер найден, английский текст не обнаружен"
        case player = "Английские субтитры найдены в плеере"
        case card = "Английские субтитры найдены в карточке"
        case portal = "Английские субтитры найдены в отдельном блоке"
        case textTrack = "Английские субтитры найдены в дорожке"
    }

    @Published private(set) var shortsCapture: ShortsCapture = .notConnected

    func clearShortsCapture() {
        if shortsCapture != .notConnected { shortsCapture = .notConnected }
    }

    func receiveShortsCapture(stage: String, source: String) {
        let next: ShortsCapture
        switch (stage, source) {
        case ("no-player", "none"): next = .noPlayer
        case ("player-busy", "none"): next = .playerBusy
        case ("awaiting-route", "none"): next = .awaitingRoute
        case ("no-source", "none"): next = .noSource
        case ("source", "player"): next = .player
        case ("source", "card"): next = .card
        case ("source", "portal"): next = .portal
        case ("source", "textTrack"): next = .textTrack
        default: return
        }
        if shortsCapture != next { shortsCapture = next }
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
    private let waitForWatchdog: @MainActor (UInt64) async throws -> Void
    var hasPendingWatchdog: Bool { watchdog != nil }
    private var restartSpent = false
    private let watchdogDelay: UInt64
    private let preparationDelay: UInt64
    private let watchdogFreshness: TimeInterval
    private let phraseDelay: UInt64
    private let uptime: () -> TimeInterval

    init(watchdogDelay: UInt64 = 10_000_000_000, preparationDelay: UInt64 = 30_000_000_000,
         watchdogFreshness: TimeInterval = 5, phraseDelay: UInt64 = 650_000_000,
         uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         waitForWatchdog: @escaping @MainActor (UInt64) async throws -> Void = {
             try await Task.sleep(nanoseconds: $0)
         }) {
        self.uptime = uptime
        self.waitForWatchdog = waitForWatchdog
        self.phraseDelay = phraseDelay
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
    private var phraseDeadline: Task<Void, Never>?
    private var phrase: Cue?
    private var previousSnapshot: [String] = []
    private var previousSnapshotAt = -Double.infinity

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
        if stage == .waiting { stage = enginePhase == .preparing ? .preparing : .captured }
        let cue = Cue(frame: frame, receivedAt: uptime())
        if phraseDelay == 0 { emit(cue); return }
        assemble(cue)
    }

    private func emit(_ cue: Cue) {
        latest = cue
        sink?.yield(cue)
        watchForStall()
    }

    private static func cueWords(_ text: String) -> [String] {
        text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    }

    private static func matchKey(_ word: String) -> String {
        let key = word.trimmingCharacters(in: .punctuationCharacters).lowercased()
        return key.isEmpty ? word : key
    }

    private func assemble(_ cue: Cue) {
        let frame = cue.frame
        let now = cue.receivedAt
        let words = Self.cueWords(frame.text)
        guard !words.isEmpty else { return }
        var overlap = 0
        if now - previousSnapshotAt < 1.8 {
            let old = previousSnapshot.map(Self.matchKey)
            let new = words.map(Self.matchKey)
            let limit = min(old.count, new.count)
            if limit > 0 {
                for n in stride(from: limit, through: 1, by: -1) {
                    if n == 1 && (phrase == nil || old.count > 1 && new.count > 1 && new[0].count < 4) {
                        continue // An ordinary common word is not good evidence of a repeated window.
                    }
                    if old.suffix(n).elementsEqual(new.prefix(n)) { overlap = n; break }
                }
            }
        }
        let additions = words.dropFirst(overlap).joined(separator: " ")
        previousSnapshot = words
        previousSnapshotAt = now

        if let waiting = phrase {
            var combined = waiting.frame.text
            if overlap > 0, let last = Self.cueWords(combined).last,
               Self.matchKey(last) == Self.matchKey(words[overlap - 1]),
               let mark = words[overlap - 1].last, ".?!,;:".contains(mark),
               let priorMark = combined.last, !".?!,;:".contains(priorMark) {
                combined.append(mark)
            }
            if !additions.isEmpty {
                if combined.count + additions.count + 1 <= 170 {
                    combined += " " + additions
                } else {
                    flushPhrase()
                    queuePhrase(Cue(frame: Frame(epoch: frame.epoch, sequence: frame.sequence, text: additions), receivedAt: now))
                    return
                }
            }
            // Anchor the complete phrase to the last source snapshot accepted by the overlay.
            phrase = Cue(frame: Frame(epoch: frame.epoch, sequence: frame.sequence, text: combined), receivedAt: now)
        } else if !additions.isEmpty {
            queuePhrase(Cue(frame: Frame(epoch: frame.epoch, sequence: frame.sequence, text: additions), receivedAt: now))
        }
    }

    private func queuePhrase(_ cue: Cue) {
        phrase = cue
        let delay = phraseDelay
        let sourceEpoch = cue.frame.epoch
        // This is a fixed window, never a debounce. Continuous speech cannot postpone it forever.
        phraseDeadline = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: delay) } catch { return }
            guard let self, self.epoch == sourceEpoch else { return }
            self.flushPhrase()
        }
    }

    private func flushPhrase() {
        phraseDeadline?.cancel()
        phraseDeadline = nil
        guard let cue = phrase else { return }
        phrase = nil
        emit(cue)
    }

    private static func translationInput(_ text: String) -> String {
        // A person's metaphorical "Goldilocks zone" is the range that suits them.
        // Leave standalone terms/names and scientific usages intact.
        text.replacingOccurrences(of: #"\b(your|my|his|her|their|our)\s+Goldilocks\s+zone\b"#,
                                  with: "$1 optimal range", options: [.regularExpression, .caseInsensitive])
    }

    private func watchForStall() {
        guard watchdog == nil, !failed, stage != .stalled, let playback = epoch else { return }
        let delay = enginePhase == .preparing ? preparationDelay : watchdogDelay
        let wait = waitForWatchdog
        watchdog = Task { @MainActor [weak self] in
            do { try await wait(delay) } catch { return }
            guard !Task.isCancelled, let self, self.epoch == playback else { return }
            self.watchdog = nil
            guard !self.failed, let latest = self.latest,
                  self.uptime() - latest.receivedAt <= self.watchdogFreshness,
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
        let stream = AsyncStream<Cue>(bufferingPolicy: .bufferingNewest(4)) { continuation in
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
                      uptime() - cue.receivedAt <= maxAge else { continue }
                let input = Self.translationInput(frame.text)
                let result: String
                if let cached = cache[input] {
                    result = cached
                } else {
                    do {
                        enginePhase = .translating
                        if stage != .displayed && stage != .translated { stage = .translating }
                        result = try await translate(input)
                    } catch {
                        guard !Task.isCancelled, streamID == id else { return }
                        enginePhase = .ready
                        if epoch == frame.epoch { stage = .cueRetry }
                        continue
                    }
                    if cache.count >= 100 { cache.removeAll(keepingCapacity: true) }
                    cache[input] = result
                }
                guard !Task.isCancelled, streamID == id else { return }
                enginePhase = .ready
                guard epoch == frame.epoch, frame.sequence > highestPublished else { continue }
                guard uptime() - cue.receivedAt <= maxAge else {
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
        phraseDeadline?.cancel()
        phraseDeadline = nil
        phrase = nil
        previousSnapshot = []
        previousSnapshotAt = -Double.infinity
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
        clearShortsCapture()
        restartForVideo()
        manualRestartRevision += 1
    }

    @MainActor func clearForNavigation() {
        clearShortsCapture()
        clearPlayback()
    }

    func reset() {
        clearShortsCapture()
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
