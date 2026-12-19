import Foundation

private enum SyntheticError: Error { case expectedFailure }
private enum FixtureFailure: Error { case deadline(String) }

@MainActor
private final class FixtureWatchdogClock {
    var now: TimeInterval = 0
    private(set) var issued = 0
    private var pending: [Int: CheckedContinuation<Void, Never>] = [:]

    func sleep(_ nanoseconds: UInt64) async {
        issued += 1
        let ticket = issued
        await withCheckedContinuation { pending[ticket] = $0 }
    }

    func fire(_ ticket: Int) { pending.removeValue(forKey: ticket)?.resume() }

    func finish() {
        let saved = pending
        pending.removeAll()
        for item in saved.values { item.resume() }
    }
}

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
        var assembler = SubtitleSentenceAssembler()
        var pending: String?
        let source = ["Testosterone", "Testosterone is", "Testosterone is not",
                      "Testosterone is not the only", "Testosterone is not the only hormone."]
        for (index, snapshot) in source.enumerated() {
            pending = assembler.process(snapshot, at: Double(index) * 0.1, pending: pending)?.phrase
        }
        guard pending == source.last, assembler.hasSentenceEnd(pending ?? ""),
              !assembler.hasSentenceEnd("Ask Dr.") else {
            throw FixtureFailure.deadline("sentence/timing boundaries lost the spoken negation")
        }
        assembler = SubtitleSentenceAssembler()
        let revisionStart = assembler.process("I went to the gym", at: 0, pending: nil)?.phrase
        let revisionEnd = assembler.process("I went to the store yesterday.", at: 0.2, pending: revisionStart)
        guard revisionEnd?.phrase == "I went to the store yesterday.", revisionEnd?.startsNew == true else {
            throw FixtureFailure.deadline("ambiguous tail revision should not silently rewrite the prior snapshot")
        }
        for (old, new) in [
            ("The dose should be five", "The dose should be ten milligrams."),
            ("The dose is 5 mg", "The dose is 10 mg daily."),
            ("Take no more than 5 mg daily", "Take no more than 10 mg."),
            ("Take 5 mg", "Take 10 mg."),
            ("5 mg", "10 mg."),
            ("Take five mg daily", "Take ten mg."),
            ("This was reported for Masteron", "This was reported for Mesterolone in that discussion."),
            ("We know they didn’t", "We know they did take it.")
        ] {
            var uncertain = SubtitleSentenceAssembler()
            let prior = uncertain.process(old, at: 0, pending: nil)?.phrase
            let next = uncertain.process(new, at: 0.1, pending: prior)
            guard prior == old, next?.phrase == new, next?.startsNew == true else {
                throw FixtureFailure.deadline("ambiguous drug, quantity or negation revision was overwritten")
            }
        }
        assembler = SubtitleSentenceAssembler()
        let first = assembler.process("It was very", at: 0, pending: nil)?.phrase
        guard assembler.process("very surprising.", at: 0.1, pending: first)?.phrase == "It was very very surprising." else {
            throw FixtureFailure.deadline("a plausible spoken repetition was deleted")
        }
        let continued = assembler.process("After a pause.", at: 2, pending: "Prior segment")
        guard continued?.phrase == "After a pause.", continued?.startsNew == true else {
            throw FixtureFailure.deadline("a speech pause joined unrelated phrases")
        }
        guard CaptionTerminology.output("DHT и рост SHBG на 0,25 мг",
                                        original: "DHT and SHBG rise at 0.25 mg") ==
                  "дигидротестостерон и рост ГСПГ на 0,25 мг",
              CaptionTerminology.output("Тестостерон не вырос на 25 мг", original: "Testosterone did not rise at 0.25 mg") ==
                  "Оригинал: Testosterone did not rise at 0.25 mg",
              CaptionTerminology.output("Концентрация 15 нг/дл", original: "Concentration 15 pg/mL") ==
                  "Оригинал: Concentration 15 pg/mL",
              CaptionTerminology.output("на 2,5 мг и 20 МЕ", original: "at 2.5mg and 20 IU") == "на 2,5 мг и 20 МЕ",
              CaptionTerminology.output("изменилось с −2 до 1 200", original: "changed from -2 to 1200") ==
                  "изменилось с −2 до 1 200",
              CaptionTerminology.output("Принимайте больше 5 мг", original: "Take no more than 5 mg") ==
                  "Оригинал: Take no more than 5 mg",
              CaptionTerminology.output("Не более 5 мг", original: "No more than 5 mg") == "Не более 5 мг",
              CaptionTerminology.output("Принимайте менее 5 мг", original: "Take no less than 5 mg") ==
                  "Оригинал: Take no less than 5 mg",
              CaptionTerminology.output("Это было 14 недель", original: "It was 14 days") ==
                  "Оригинал: It was 14 days",
              CaptionTerminology.output("Это было 14 дней", original: "It was 14 days") == "Это было 14 дней",
              CaptionTerminology.output("Уровень поднялся", original: "It didn’t rise") == "Оригинал: It didn’t rise",
              CaptionTerminology.output("Уровень не поднялся", original: "It didn’t rise") == "Уровень не поднялся",
              CaptionTerminology.output("андрогенного рецептора и DHT2", original: "androgen receptor and DHT2") ==
                  "андрогенного рецептора и DHT2" else {
            throw FixtureFailure.deadline("glossary or numeric safety produced an unsafe result")
        }
        let diagnostics = LocalCaptions()
        let marker = "Opaque_caption_cookie_bearer_https://private.invalid/watch?v=short000001"
        var rawDiagnostics: [String: Any] = [
            "stage": "source", "source": "card", "selection": "card", "playback": "paused",
            "cards": 3, "eligible": 1, "videos": 2, "frames": 0, "visiblePercent": 98,
            "captured": 14, "queued": 2, "painted": 11, "rejected": 1, "recoveries": 3,
            "caption": marker, "currentSrc": marker, "url": marker, "token": marker, "videoId": marker
        ]
        guard let report = LocalCaptions.safeShortsReport(rawDiagnostics, translation: .waiting,
                 version: "2.0", build: marker), report.contains("visible 98%"),
              report.contains("captured 14"), !report.contains(marker), !report.contains("private.invalid")
        else { throw FixtureFailure.deadline("safe diagnostics projection leaked or dropped metrics") }
        rawDiagnostics["source"] = marker
        guard LocalCaptions.safeShortsReport(rawDiagnostics, translation: .waiting) == nil
        else { throw FixtureFailure.deadline("allowed unsanitized page text as provider") }
        rawDiagnostics["source"] = "card"
        rawDiagnostics["visiblePercent"] = 101
        guard LocalCaptions.safeShortsReport(rawDiagnostics, translation: .waiting) == nil
        else { throw FixtureFailure.deadline("allowed an out-of-range diagnostics field") }
        guard diagnostics.shortsCapture == .notConnected else {
            throw FixtureFailure.deadline("not-connected diagnostic missing")
        }
        let shortA = URL(string: "https://m.youtube.com/shorts/short000001")!
        let shortB = URL(string: "https://m.youtube.com/shorts/short000002")!
        diagnostics.updateShortsDiagnosticsRoute(shortA)
        diagnostics.setShortsDiagnosticsEnabled(true)
        diagnostics.requestShortsDiagnosticsCopy()
        guard let oldConsent = diagnostics.shortsDiagnosticsCopyTicket(for: shortA) else {
            throw FixtureFailure.deadline("copy request missing")
        }
        diagnostics.setShortsDiagnosticsEnabled(false)
        diagnostics.setShortsDiagnosticsEnabled(true)
        guard !diagnostics.consumeShortsDiagnosticsCopy(oldConsent, for: shortA),
              diagnostics.shortsDiagnosticsCopyTicket(for: shortA) == nil else {
            throw FixtureFailure.deadline("old delayed copy revived after consent off/on")
        }
        diagnostics.requestShortsDiagnosticsCopy()
        guard let oldRoute = diagnostics.shortsDiagnosticsCopyTicket(for: shortA) else {
            throw FixtureFailure.deadline("copy request after new consent missing")
        }
        diagnostics.updateShortsDiagnosticsRoute(shortB)
        diagnostics.updateShortsDiagnosticsRoute(shortA)
        guard !diagnostics.consumeShortsDiagnosticsCopy(oldRoute, for: shortA) else {
            throw FixtureFailure.deadline("old delayed copy revived after leaving and returning to same Short")
        }
        diagnostics.requestShortsDiagnosticsCopy()
        guard let oldPlayback = diagnostics.shortsDiagnosticsCopyTicket(for: shortA) else {
            throw FixtureFailure.deadline("copy request after re-entry missing")
        }
        diagnostics.invalidateShortsDiagnosticsPlayback()
        guard !diagnostics.consumeShortsDiagnosticsCopy(oldPlayback, for: shortA) else {
            throw FixtureFailure.deadline("old delayed copy revived across same-route playback reset")
        }
        diagnostics.requestShortsDiagnosticsCopy()
        guard let freshTicket = diagnostics.shortsDiagnosticsCopyTicket(for: shortA),
              diagnostics.consumeShortsDiagnosticsCopy(freshTicket, for: shortA),
              !diagnostics.consumeShortsDiagnosticsCopy(freshTicket, for: shortA) else {
            throw FixtureFailure.deadline("fresh copy permission must be usable exactly once")
        }
        diagnostics.receiveShortsCapture(stage: "source", source: "portal")
        diagnostics.receiveShortsCapture(stage: "source", source: "unexpected private text")
        guard diagnostics.shortsCapture == .portal else {
            throw FixtureFailure.deadline("allowlisted capture source not retained")
        }
        diagnostics.restartManually()
        guard diagnostics.shortsCapture == .notConnected else {
            throw FixtureFailure.deadline("restart retained stale Shorts diagnostics")
        }
        diagnostics.receiveShortsCapture(stage: "no-player", source: "none")
        diagnostics.clearForNavigation()
        guard diagnostics.shortsCapture == .notConnected else {
            throw FixtureFailure.deadline("navigation retained stale Shorts diagnostics")
        }
        let state = LocalCaptions(phraseDelay: 0)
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
        let recovery = LocalCaptions(watchdogDelay: 200_000_000, preparationDelay: 250_000_000, phraseDelay: 0)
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
        let clock = FixtureWatchdogClock()
        let paused = LocalCaptions(watchdogDelay: 300_000_000, watchdogFreshness: 0.18, phraseDelay: 0,
            uptime: { clock.now }, waitForWatchdog: { await clock.sleep($0) })
        defer { paused.reset(); clock.finish() }

        paused.receive(epoch: "before-pause", sequence: 1, text: "paused old cue")
        try await wait("initial watchdog not armed") { clock.issued == 1 }
        clock.now = 0.42
        clock.fire(1)
        try await wait("stale watchdog did not expire") { !paused.hasPendingWatchdog }
        guard paused.restartRevision == 0 else {
            throw FixtureFailure.deadline("translated from an inactive player")
        }

        paused.receive(epoch: "before-pause", sequence: 2, text: "resumed cue")
        try await wait("resume did not schedule watchdog") { clock.issued == 2 }
        clock.now = 0.68
        paused.receive(epoch: "before-pause", sequence: 3, text: "fresh resumed cue")
        clock.now = 0.72
        clock.fire(2)
        try await wait("watchdog failed to re-arm after a pause") { paused.restartRevision == 1 && clock.issued == 3 }

        paused.reset()
        paused.receive(epoch: "old-js-epoch", sequence: 1, text: "old player")
        try await wait("old epoch did not schedule watchdog") { clock.issued == 4 }
        paused.receive(epoch: "new-js-epoch", sequence: 1, text: "new player")
        try await wait("new epoch did not schedule watchdog") { clock.issued == 5 }
        clock.fire(3)
        clock.fire(4)
        clock.now = 1.0
        paused.receive(epoch: "new-js-epoch", sequence: 2, text: "new player still active")
        clock.now = 1.02
        clock.fire(5)
        try await wait("new JS epoch failed to re-arm watchdog") { paused.restartRevision == 2 }
        let manual = LocalCaptions(phraseDelay: 0)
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
        let phrases = LocalCaptions(phraseDelay: 150_000_000)
        var requests: [String] = []
        let phraseTask = Task {
            await phrases.run(prepare: {}, translate: {
                requests.append($0)
                return "Связная фраза"
            })
        }
        defer { phraseTask.cancel(); phrases.reset() }
        phrases.receive(epoch: "rolling", sequence: 1, text: "When I started")
        phrases.receive(epoch: "rolling", sequence: 2, text: "When I started training")
        phrases.receive(epoch: "rolling", sequence: 3, text: "started training, I kept a journal")
        phrases.receive(epoch: "rolling", sequence: 4, text: "kept a journal.")
        try await wait("rolling cues were not assembled by the deadline") { phrases.rendered?.sequence == 4 }
        guard requests == ["When I started training, I kept a journal."] else {
            throw FixtureFailure.deadline("rolling captions repeated or lost words")
        }
        phrases.receive(epoch: "rolling", sequence: 5, text: "kept a journal. I recorded every workout.")
        try await wait("cross-window continuation did not render") { phrases.rendered?.sequence == 5 }
        guard requests.last == "I recorded every workout." else {
            throw FixtureFailure.deadline("continuation repeated part of a shown phrase")
        }
        phrases.receive(epoch: "rolling", sequence: 6, text: "This stale fragment must never be shown.")
        phrases.receive(epoch: "next-phrase-video", sequence: 7, text: "A new episode starts now.")
        try await wait("new video lost first phrase") { phrases.rendered?.sequence == 7 }
        guard requests.count == 3, requests.last == "A new episode starts now." else {
            throw FixtureFailure.deadline("a buffered fragment survived its playback epoch")
        }
        phrases.receive(epoch: "next-phrase-video", sequence: 8, text: "Find your Goldilocks zone between 15 and 25.")
        try await wait("person-specific idiom did not translate") { phrases.rendered?.sequence == 8 }
        guard requests.last == "Find your optimal range between 15 and 25." else {
            throw FixtureFailure.deadline("person-specific idiom normalization lost context or numbers")
        }
        phrases.receive(epoch: "next-phrase-video", sequence: 9, text: "Earth orbits in the Goldilocks zone.")
        try await wait("scientific term did not translate") { phrases.rendered?.sequence == 9 }
        guard requests.last == "Earth orbits in the Goldilocks zone." else {
            throw FixtureFailure.deadline("normalization rewrote a scientific term")
        }

        // Clock moves independently of the actual sleep. The JS pending timestamp
        // belongs to the source sample, not the moment Swift assembles a phrase.
        var monotonicNow: TimeInterval = 100
        let lagged = LocalCaptions(phraseDelay: 50_000_000, uptime: { monotonicNow })
        let lagTask = Task {
            await lagged.run(prepare: {}, translate: { _ in
                monotonicNow = 104.1
                return "Слишком поздний перевод"
            })
        }
        defer { lagTask.cancel(); lagged.reset() }
        lagged.receive(epoch: "late-phrase", sequence: 1, text: "Some caption at time one hundred.")
        monotonicNow = 103.9
        try await wait("buffering reset the source caption deadline") { lagged.stage == .late }
        guard lagged.rendered == nil else {
            throw FixtureFailure.deadline("expired phrase reached the overlay")
        }

        let guarded = LocalCaptions(phraseDelay: 100_000_000)
        var guardedRequests: [String] = []
        let guardedTask = Task {
            await guarded.run(prepare: {}, translate: {
                guardedRequests.append($0)
                return $0.contains("10") ? "Доза составляет 10 мг ежедневно." : "Доза составляет 5 мг."
            })
        }
        defer { guardedTask.cancel(); guarded.reset() }
        guarded.receive(epoch: "ambiguous-dose", sequence: 1, text: "The dose is 5 mg")
        guarded.receive(epoch: "ambiguous-dose", sequence: 2, text: "The dose is 10 mg daily.")
        try await wait("new independent dose cue did not render") { guarded.rendered?.sequence == 2 }
        guard !guardedRequests.contains(where: { $0.contains("5") && $0.contains("10") }),
              guardedRequests.last == "The dose is 10 mg daily." else {
            throw FixtureFailure.deadline("overlapping revisions created a synthetic combined dosing cue")
        }

        print("Rolling source windows became ordered phrases without repeated words")
        print("Manual restart clears and recaptures after a single request")
        print("Native loop recovered from a failed cue and a stalled request, ignored stale results, and translated consecutive videos")
    }
}
