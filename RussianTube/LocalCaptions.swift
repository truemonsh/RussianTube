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
        case cueRetry = "Не удалось перевести реплику. Продолжаем со следующей."
        case translated = "Перевод Apple получен"
        case displayed = "Плеер принял русскую реплику"
        case missed = "Плеер не показал русскую реплику"
        case bridgeError = "Не удалось передать перевод плееру"
    }

    @Published private(set) var rendered: Frame?
    @Published private(set) var stage: Stage = .waiting
    @Published private(set) var failed = false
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
        if stage == .waiting { stage = .captured }
        sink?.yield(cue)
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
    @MainActor func run(_ session: TranslationSession) async {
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
            if streamID == id { sink?.finish(); sink = nil; streamID = nil }
        }
        var cache: [String: String] = [:]
        do {
            try await prepare()
            guard !Task.isCancelled, streamID == id else { return }
            failed = false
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
                        result = try await translate(frame.text)
                    } catch {
                        guard !Task.isCancelled, streamID == id else { return }
                        if epoch == frame.epoch { stage = .cueRetry }
                        continue
                    }
                    if cache.count >= 100 { cache.removeAll(keepingCapacity: true) }
                    cache[frame.text] = result
                }
                guard !Task.isCancelled, streamID == id else { return }
                guard epoch == frame.epoch, frame.sequence > highestPublished,
                      ProcessInfo.processInfo.systemUptime - cue.receivedAt <= maxAge else { continue }
                highestPublished = frame.sequence
                if stage != .displayed && stage != .translated { stage = .translated }
                rendered = Frame(epoch: frame.epoch, sequence: frame.sequence, text: result)
            }
        } catch {
            if !Task.isCancelled, streamID == id { failed = true }
        }
    }

    private func clearPlayback() {
        epoch = nil
        highestReceived = 0
        highestPublished = 0
        highestAcknowledged = 0
        latest = nil
        if rendered != nil { rendered = nil }
        if stage != .waiting { stage = .waiting }
    }

    @MainActor func clearForNavigation() {
        clearPlayback()
    }

    func reset() {
        sink?.finish()
        sink = nil
        streamID = nil
        clearPlayback()
        failed = false
    }
}

@available(iOS 18.0, *)
struct CaptionTranslationTask: ViewModifier {
    let enabled: Bool
    let captions: LocalCaptions
    @State private var configuration: TranslationSession.Configuration?

    func body(content: Content) -> some View {
        content
            .translationTask(configuration) { session in
                await captions.run(session)
            }
            .onChange(of: enabled, initial: true) { _, value in
                configuration = value ? .init(source: .init(identifier: "en"),
                                               target: .init(identifier: "ru")) : nil
            }
    }
}
