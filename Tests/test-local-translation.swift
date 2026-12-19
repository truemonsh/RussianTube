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
        let recovery = LocalCaptions(watchdogDelay: 200_000_000, preparationDelay: 250_000_000)
        var releaseOld: CheckedContinuation<String, Never>?
        let stalled = Task {
            await recovery.run(prepare: {}, translate: { _ in
                await withCheckedContinuation { releaseOld = $0 }
            })
        }
        defer {
            releaseOld?.resume(returning: "Старый ответ")
            stalled.cancel()
            recovery.reset()
        }
        recovery.receive(epoch: "stall", sequence: 1, text: "blocked cue")
        try await wait("stalled Apple request did not begin") { releaseOld != nil }
        recovery.receive(epoch: "stall", sequence: 2, text: "fresh cue")
        try await wait("stalled request did not request exactly one replacement") {
            recovery.restartRevision == 1
        }
        let replacement = Task {
            await recovery.run(prepare: {}, translate: { _ in "Свежий ответ" })
        }
        defer { replacement.cancel() }
        try await wait("replacement lost newest cue") { recovery.rendered?.sequence == 2 }
        releaseOld?.resume(returning: "Старый ответ")
        releaseOld = nil
        await stalled.value
        guard recovery.rendered?.text == "Свежий ответ", recovery.restartRevision == 1 else {
            throw FixtureFailure.deadline("late result disturbed the replacement session")
        }
        recovery.restartForVideo()
        guard recovery.rendered == nil, recovery.restartRevision == 2 else {
            throw FixtureFailure.deadline("new video did not clear the old engine")
        }
        let next = Task {
            await recovery.run(prepare: {}, translate: { _ in "Следующий ролик" })
        }
        defer { next.cancel() }
        recovery.receive(epoch: "next", sequence: 1, text: "new video cue")
        try await wait("new video did not translate with a fresh engine") { recovery.rendered?.epoch == "next" }
        let paused = LocalCaptions(watchdogDelay: 300_000_000, watchdogFreshness: 0.18)
        defer { paused.reset() }
        paused.receive(epoch: "before-pause", sequence: 1, text: "paused old cue")
        try await Task.sleep(nanoseconds: 420_000_000)
        guard paused.restartRevision == 0 else {
            throw FixtureFailure.deadline("translated from an inactive player")
        }
        // Next cue on the SAME epoch re-arms, then a different JS epoch
        // takes over without needing a URL change.
        for n in 2...5 {
            paused.receive(epoch: "before-pause", sequence: n, text: "resumed cue")
            try await Task.sleep(nanoseconds: 90_000_000)
        }
        guard paused.restartRevision == 1 else {
            throw FixtureFailure.deadline("watchdog failed to re-arm after a pause")
        }
        paused.reset()
        paused.receive(epoch: "old-js-epoch", sequence: 1, text: "old player")
        try await Task.sleep(nanoseconds: 90_000_000)
        for n in 1...4 {
            paused.receive(epoch: "new-js-epoch", sequence: n, text: "new player")
            try await Task.sleep(nanoseconds: 90_000_000)
        }
        guard paused.restartRevision == 2 else {
            throw FixtureFailure.deadline("new JS epoch failed to re-arm watchdog")
        }
        let manual = LocalCaptions()
        defer { manual.reset() }
        manual.receive(epoch: "old-manual-epoch", sequence: 1, text: "old cue")
        manual.restartManually()
        manual.restartManually()
        guard manual.restartRevision == 1, manual.manualRestartRevision == 1,
              manual.stage == .waiting else {
            throw FixtureFailure.deadline("manual restart must clear the old cue, even on a double tap")
        }
        let rebuilt = Task {
            await manual.run(prepare: {}, translate: { _ in "Свежая реплика" })
        }
        defer { rebuilt.cancel() }
        manual.receive(epoch: "new-manual-epoch", sequence: 1, text: "recaptured cue")
        try await wait("manually restarted session did not translate") { manual.rendered?.epoch == "new-manual-epoch" }
        print("Manual restart clears and recaptures after a single request")
        print("Native loop recovered from a failed cue and a stalled request, ignored stale results, and translated consecutive videos")
    }
}
