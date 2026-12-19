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
        // A → search/home → B: retain the active translator, clear A's overlay,
        // and reject a late render from its old playback epoch.
        state.clearForNavigation()
        guard state.rendered == nil, state.stage == .waiting else {
            throw FixtureFailure.deadline("navigation retained stale playback")
        }
        state.receive(epoch: "next-video", sequence: 1, text: "different video")
        try await wait("new video not translated after leaving player") {
            state.rendered?.epoch == "next-video"
        }
        state.acknowledge(.init(epoch: "normal-speed", sequence: 99, text: "Старый перевод"),
                          accepted: true, bridgeFailed: false)
        guard state.stage == .translated else {
            throw FixtureFailure.deadline("old playback changed the new video status")
        }
        // Direct autoplay or a Shorts swipe activates another epoch without toggling translation.
        state.receive(epoch: "direct-video", sequence: 1, text: "different video again")
        try await wait("direct video switch did not resume translation") {
            state.rendered?.epoch == "direct-video"
        }
        print("Native loop recovered from a failed cue and translated consecutive video epochs")
    }
}
