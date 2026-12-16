import Foundation

private enum SyntheticError: Error { case expectedFailure }
private enum FixtureFailure: Error { case deadline(String) }

@main
struct TranslationLoopFixture {
    @MainActor static func wait(_ label: String, _ condition: () -> Bool) async throws {
        for _ in 0..<350 {
            if condition() { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        throw FixtureFailure.deadline(label)
    }

    @MainActor static func main() async throws {
        let state = LocalCaptions()
        var previousStarted = false
        let task = Task {
            await state.run(prepare: {}, translate: { text in
                switch text {
                case "previous short":
                    previousStarted = true
                    try await Task.sleep(nanoseconds: 150_000_000)
                    return "НЕ ПОКАЗЫВАТЬ"
                case "first cue": throw SyntheticError.expectedFailure
                case "slow followup":
                    try await Task.sleep(nanoseconds: 2_100_000_000)
                    return "Русский перевод после задержки"
                default: return "Поток продолжился"
                }
            })
        }
        defer { task.cancel(); state.reset() }
        state.receive(epoch: "normal-speed", sequence: 1, text: "first cue")
        try await wait("per-cue error did not surface") { state.stage == .cueRetry }
        guard !state.failed else { throw FixtureFailure.deadline("non-terminal cue error stopped the session") }
        state.receive(epoch: "normal-speed", sequence: 2, text: "slow followup")
        try await wait("delayed followup not rendered") { state.rendered?.sequence == 2 }
        state.receive(epoch: "normal-speed", sequence: 3, text: "continued cue")
        try await wait("loop stopped after first rendering") { state.rendered?.sequence == 3 }
        state.receive(epoch: "first-short", sequence: 1, text: "previous short")
        try await wait("previous short never started") { previousStarted }
        state.invalidate(epoch: "first-short")
        try await Task.sleep(nanoseconds: 210_000_000)
        guard state.rendered == nil else { throw FixtureFailure.deadline("previous Short leaked after navigation") }
        state.receive(epoch: "next-short", sequence: 1, text: "current short")
        try await wait("stream did not survive navigation") { state.rendered?.epoch == "next-short" }
        print("Native loop continued after a thrown cue and discarded a stale translation after navigation")
    }
}
