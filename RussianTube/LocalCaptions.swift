import SwiftUI
import Translation

final class LocalCaptions: ObservableObject {
    struct Cue {
        let token: String
        let text: String
    }
    struct Rendered {
        let token: String
        let text: String
    }
    @Published private(set) var rendered: Rendered?
    @Published private(set) var failed = false
    private var latest: Cue?
    private var sink: AsyncStream<Cue>.Continuation?
    private var streamID: UUID?

    func receive(token: String, text: String) {
        guard token.count < 90, !text.isEmpty, text.count <= 420 else { return }
        let cue = Cue(token: token, text: text)
        latest = cue
        sink?.yield(cue)
    }

    @available(iOS 18.0, *)
    @MainActor func run(_ session: TranslationSession) async {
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
            try await session.prepareTranslation()
            guard !Task.isCancelled, streamID == id else { return }
            failed = false
            for await cue in stream {
                guard !Task.isCancelled, streamID == id else { return }
                let result: String
                if let cached = cache[cue.text] {
                    result = cached
                } else {
                    result = try await session.translate(cue.text).targetText
                    if cache.count >= 100 { cache.removeAll(keepingCapacity: true) }
                    cache[cue.text] = result
                }
                guard !Task.isCancelled, streamID == id else { return }
                if latest?.token == cue.token {
                    rendered = Rendered(token: cue.token, text: result)
                }
            }
        } catch {
            if !Task.isCancelled, streamID == id { failed = true }
        }
    }

    func reset() {
        sink?.finish()
        sink = nil
        streamID = nil
        latest = nil
        rendered = nil
        failed = false
    }
}

@available(iOS 18.0, *)
struct CaptionTranslationTask: ViewModifier {
    let enabled: Bool
    @ObservedObject var captions: LocalCaptions

    func body(content: Content) -> some View {
        content.translationTask(enabled ? .init(source: .init(identifier: "en"),
                                                target: .init(identifier: "ru")) : nil) { session in
            await captions.run(session)
        }
    }
}
