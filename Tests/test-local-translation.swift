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
        let task = Task {
            await state.run(prepare: {}, translate: { text in
                switch text {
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
        print("Native loop continued after a thrown cue and rendered a delayed followup")
    }
}
