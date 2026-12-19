import Foundation
import SwiftUI
import Translation

@MainActor
protocol TranslationProvider {
    func prepare() async throws
    func translate(_ source: String) async throws -> String
}

@available(iOS 18.0, *)
@MainActor
private struct AppleCaptionTranslationProvider: TranslationProvider {
    let session: TranslationSession

    func prepare() async throws { try await session.prepareTranslation() }
    func translate(_ source: String) async throws -> String {
        try await session.translate(source).targetText
    }
}

@MainActor
private struct ClosureCaptionTranslationProvider: TranslationProvider {
    let prepareAction: () async throws -> Void
    let translateAction: (String) async throws -> String

    func prepare() async throws { try await prepareAction() }
    func translate(_ source: String) async throws -> String { try await translateAction(source) }
}

// Each update is a snapshot, not an independent utterance. Keep only a short
// rolling history; callers clear it on any playback epoch change.
struct SubtitleSentenceAssembler {
    private var previous: [String] = []
    private var previousAt = -Double.infinity

    static func words(_ text: String) -> [String] {
        text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    }

    private static func key(_ word: String) -> String {
        let value = word.trimmingCharacters(in: CharacterSet(charactersIn: "\"“”«»()[]!?;,:.")).lowercased()
        return value.isEmpty ? word : value
    }

    private static func endsSentence(_ word: String) -> Bool {
        let clean = word.trimmingCharacters(in: CharacterSet(charactersIn: "\"”»)]"))
        guard let mark = clean.last, ".?!".contains(mark) else { return false }
        let lower = clean.lowercased()
        let abbreviations: Set<String> = ["dr.", "mr.", "mrs.", "ms.", "prof.", "vs.", "etc.", "e.g.", "i.e.", "u.s."]
        return !abbreviations.contains(lower) && clean.count > 2
    }

    func hasSentenceEnd(_ text: String) -> Bool {
        Self.words(text).last.map(Self.endsSentence) ?? false
    }

    mutating func process(_ text: String, at now: TimeInterval, pending: String?) -> (phrase: String, startsNew: Bool)? {
        let words = Self.words(text)
        guard !words.isEmpty else { return nil }
        let old = previous.map(Self.key)
        let new = words.map(Self.key)
        let prior = pending.map(Self.words)
        let fresh = now >= previousAt && now - previousAt < 1.8
        previous = words
        previousAt = now

        if fresh, let prior, let priorLast = prior.last, !Self.endsSentence(priorLast),
           Self.looksLikeAmbiguousRevision(old: old, new: new) {
            // The DOM supplies no reliable revision identity. Keep both
            // snapshots separate rather than silently replacing a word.
            return (words.joined(separator: " "), true)
        }

        var overlap = 0
        if fresh, !old.isEmpty {
            let limit = min(old.count, new.count)
            for n in stride(from: limit, through: 1, by: -1) {
                if n == 1 {
                    guard pending != nil, let first = words.first else { continue }
                    // Ordinary single-word overlap is ambiguous; preserve
                    // intentional repetitions unless it is growing a first word.
                    if old.count > 1 { continue }
                    if words.count == 1 && Self.endsSentence(first) { continue }
                }
                if old.suffix(n).elementsEqual(new.prefix(n)) { overlap = n; break }
            }
        }

        let additions = Array(words.dropFirst(overlap))
        if var combined = prior {
            if !fresh { return (words.joined(separator: " "), true) }
            if overlap > 0, let last = combined.last,
               Self.key(last) == Self.key(words[overlap - 1]),
               let mark = words[overlap - 1].last, ".?!,;:".contains(mark),
               let priorMark = last.last, !".?!,;:".contains(priorMark) {
                combined[combined.count - 1].append(mark)
            }
            if additions.isEmpty { return (combined.joined(separator: " "), false) }
            let candidate = (combined + additions).joined(separator: " ")
            if candidate.count <= 170 { return (candidate, false) }
        }
        let next = additions.joined(separator: " ")
        return next.isEmpty ? nil : (next, pending != nil)
    }

    private static func looksLikeAmbiguousRevision(old: [String], new: [String]) -> Bool {
        guard !old.isEmpty, !new.isEmpty else { return false }
        let common = zip(old, new).prefix(while: { $0.0 == $0.1 }).count
        // A shorter or longer snapshot can be a revision. Exact prefixes
        // remain ordinary cumulative auto-captions.
        guard common < old.count && common < new.count else { return false }
        if common >= 3 { return true }

        let matchingSuffix = zip(old.reversed(), new.reversed()).prefix(while: { $0.0 == $0.1 }).count
        let suffix = min(matchingSuffix, min(old.count, new.count) - common)
        guard common > 0 || suffix > 0 else { return false }
        let older = Array(old[common..<(old.count - suffix)])
        let newer = Array(new[common..<(new.count - suffix)])
        return older.contains(where: isSensitiveToken) || newer.contains(where: isSensitiveToken)
    }

    private static func isSensitiveToken(_ word: String) -> Bool {
        if word.contains(where: { $0.isNumber }) || word.hasSuffix("n't") || word.hasSuffix("n’t") {
            return true
        }
        let lexicon: Set<String> = [
            "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
            "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
            "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "thousand", "half", "point",
            "no", "not", "never", "without", "cannot", "mg", "mcg", "µg", "μg", "ug", "g", "ml", "iu",
            "second", "seconds", "minute", "minutes", "hour", "hours", "day", "days", "week", "weeks",
            "month", "months", "year", "years", "pg/ml", "ng/dl", "nmol/l", "pmol/l"
        ]
        return lexicon.contains(word) || CaptionTerminology.glossary.contains {
            $0.0.lowercased() == word
        }
    }
}

enum CaptionTerminology {
    // Match only a complete untranslated Latin term in the result. Do not
    // rewrite declined Russian forms or choose a drug based on fuzzy matching.
    static let glossary: [(String, String)] = [
        ("androgen receptor", "андрогенный рецептор"), ("insulin sensitivity", "чувствительность к инсулину"),
        ("testosterone", "тестостерон"), ("estradiol", "эстрадиол"), ("DHT", "дигидротестостерон"),
        ("SHBG", "ГСПГ"), ("aromatase", "ароматаза"), ("prolactin", "пролактин"),
        ("progesterone", "прогестерон"), ("pregnenolone", "прегненолон"), ("Masteron", "Мастерон"),
        ("drostanolone", "дростанолон"), ("boldenone", "болденон"), ("stanozolol", "станозолол"),
        ("mesterolone", "местеролон"), ("neurosteroids", "нейростероиды"),
        ("bioavailability", "биодоступность"), ("half-life", "период полувыведения"), ("hypertrophy", "гипертрофия")
    ]

    static func input(_ text: String) -> String {
        text.replacingOccurrences(of: #"\b(your|my|his|her|their|our)\s+Goldilocks\s+zone\b"#,
                                  with: "$1 optimal range", options: [.regularExpression, .caseInsensitive])
    }

    static func output(_ translated: String, original: String) -> String {
        // If a translated numeric sequence disagrees, show the original instead
        // of silently displaying a materially different quantity.
        guard quantities(in: translated) == quantities(in: original),
              preservesExplicitQualifiers(source: original, target: translated)
        else { return "Оригинал: " + original }
        return glossary.reduce(translated) { current, entry in
            let term = NSRegularExpression.escapedPattern(for: entry.0)
            return current.replacingOccurrences(of: "(?<![\\p{L}\\p{N}_])\(term)(?![\\p{L}\\p{N}_])",
                with: entry.1, options: [.regularExpression, .caseInsensitive])
        }
    }

    private static let numberPattern = try! NSRegularExpression(
        pattern: #"(?<![\p{L}\p{N}])[+\-−]?(?:[0-9]{1,3}(?:[ \u00A0\u202F][0-9]{3})+|[0-9]+)(?:[.,][0-9]+)?"#
    )

    private static let unitPattern = try! NSRegularExpression(
        pattern: #"^\s*(pg/ml|пг/мл|ng/dl|нг/дл|pmol/l|пмоль/л|nmol/l|нмоль/л|mcg|[µμu]g|мкг|mg|мг|ml|мл|iu|ме|seconds?|секунд(?:а|ы|у)?|minutes?|минут(?:а|ы|у)?|hours?|час(?:а|ов)?|days?|день|дня|дней|дни|сутки|суток|weeks?|недел(?:я|и|ь|ю)|months?|месяц(?:а|ев)?|years?|год(?:а|ов)?|лет|g|г|%)($|[^\p{L}\p{N}])"#,
        options: [.caseInsensitive]
    )

    private static let units: [String: String] = [
        "pg/ml": "pg/ml", "пг/мл": "pg/ml", "ng/dl": "ng/dl", "нг/дл": "ng/dl",
        "pmol/l": "pmol/l", "пмоль/л": "pmol/l", "nmol/l": "nmol/l", "нмоль/л": "nmol/l",
        "mcg": "mcg", "µg": "mcg", "μg": "mcg", "ug": "mcg", "мкг": "mcg",
        "mg": "mg", "мг": "mg", "ml": "ml", "мл": "ml", "iu": "iu", "ме": "iu",
        "g": "g", "г": "g", "%": "%",
        "second": "second", "seconds": "second", "секунда": "second", "секунды": "second", "секунду": "second", "секунд": "second",
        "minute": "minute", "minutes": "minute", "минута": "minute", "минуты": "minute", "минуту": "minute", "минут": "minute",
        "hour": "hour", "hours": "hour", "час": "hour", "часа": "hour", "часов": "hour",
        "day": "day", "days": "day", "день": "day", "дня": "day", "дней": "day", "дни": "day", "сутки": "day", "суток": "day",
        "week": "week", "weeks": "week", "неделя": "week", "недели": "week", "недель": "week", "неделю": "week",
        "month": "month", "months": "month", "месяц": "month", "месяца": "month", "месяцев": "month",
        "year": "year", "years": "year", "год": "year", "года": "year", "годов": "year", "лет": "year"
    ]

    private static func contains(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private static func preservesExplicitQualifiers(source: String, target: String) -> Bool {
        // Conservative filter for a small allow-list of explicit negative or
        // comparative constructions. This is not semantic validation.
        let limits = [
            (#"\b(?:no\s+more\s+than|not\s+more\s+than|at\s+most|do(?:n't|n’t|\s+not)\s+exceed)\b"#,
             #"\b(?:не\s+(?:более|больше|выше|превыш\w*)|максимум|не\s+долж\w*\s+превыш\w*)\b"#),
            (#"\b(?:no\s+less\s+than|not\s+less\s+than|at\s+least)\b"#,
             #"\b(?:не\s+(?:менее|меньше|ниже)|минимум|как\s+минимум)\b"#)
        ]
        var remainingSource = source
        var remainingTarget = target
        for (en, ru) in limits where contains(source, en) {
            if !contains(target, ru) { return false }
            remainingSource = remainingSource.replacingOccurrences(of: en, with: "", options: [.regularExpression, .caseInsensitive])
            remainingTarget = remainingTarget.replacingOccurrences(of: ru, with: "", options: [.regularExpression, .caseInsensitive])
        }
        let enNegation = #"\b(?:not|no|never|neither|nothing|without|cannot)\b|n['’]t\b"#
        let ruNegation = #"\b(?:не|ни|нет|никогда|ничего|ничто|никто|без|нельзя|невозможно|запрещено)\b"#
        return !contains(remainingSource, enNegation) || contains(remainingTarget, ruNegation)
    }

    private struct Quantity: Equatable {
        let value: String
        let unit: String?
    }

    private static func quantities(in text: String) -> [Quantity] {
        numberPattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            guard let range = Range(match.range, in: text) else { return nil }
            let value = text[range].replacingOccurrences(of: #"[ \u00A0\u202F]"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: "−", with: "-")
                .replacingOccurrences(of: ",", with: ".")
            let suffix = String(text[range.upperBound...])
            let matchedUnit = unitPattern.firstMatch(in: suffix, range: NSRange(suffix.startIndex..., in: suffix))
                .flatMap { Range($0.range(at: 1), in: suffix) }
                .map { String(suffix[$0]).lowercased() }
            return Quantity(value: value, unit: matchedUnit.flatMap { units[$0] })
        }
    }
}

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
    @Published private(set) var shortsDiagnosticsEnabled = false
    @Published private(set) var shortsCopyRevision = 0
    struct ShortsCopyTicket: Equatable {
        let revision: Int
        let consent: UUID
        let playback: UUID
    }
    private(set) var shortsDiagnosticsConsent = UUID()
    private var shortsDiagnosticsPlayback = UUID()
    private var shortsDiagnosticsRoute: URL?
    private var pendingShortsCopy: ShortsCopyTicket?
    @Published private(set) var shortsCopyResult: String?

    func setShortsDiagnosticsEnabled(_ value: Bool) {
        guard shortsDiagnosticsEnabled != value else { return }
        shortsDiagnosticsConsent = UUID()
        pendingShortsCopy = nil
        shortsDiagnosticsEnabled = value
        shortsCopyResult = nil
    }

    func requestShortsDiagnosticsCopy() {
        guard shortsDiagnosticsEnabled else { return }
        shortsCopyResult = nil
        shortsCopyRevision += 1
        pendingShortsCopy = ShortsCopyTicket(revision: shortsCopyRevision,
            consent: shortsDiagnosticsConsent, playback: shortsDiagnosticsPlayback)
    }

    func updateShortsDiagnosticsRoute(_ route: URL?) {
        guard shortsDiagnosticsRoute != route else { return }
        shortsDiagnosticsRoute = route
        invalidateShortsDiagnosticsPlayback()
    }

    func invalidateShortsDiagnosticsPlayback() {
        shortsDiagnosticsPlayback = UUID()
        pendingShortsCopy = nil
        if shortsCopyResult != nil { shortsCopyResult = nil }
    }

    func shortsDiagnosticsCopyTicket(for route: URL) -> ShortsCopyTicket? {
        guard shortsDiagnosticsEnabled, shortsDiagnosticsRoute == route,
              let pending = pendingShortsCopy,
              pending.consent == shortsDiagnosticsConsent,
              pending.playback == shortsDiagnosticsPlayback else { return nil }
        return pending
    }

    func consumeShortsDiagnosticsCopy(_ ticket: ShortsCopyTicket, for route: URL) -> Bool {
        guard shortsDiagnosticsCopyTicket(for: route) == ticket else { return false }
        pendingShortsCopy = nil
        return true
    }

    func acknowledgeShortsDiagnosticsCopy(_ copied: Bool, ticket: ShortsCopyTicket) {
        guard shortsDiagnosticsEnabled, ticket.consent == shortsDiagnosticsConsent,
              ticket.playback == shortsDiagnosticsPlayback,
              ticket.revision == shortsCopyRevision else { return }
        shortsCopyResult = copied ? "Диагностика скопирована" : "Диагностика ещё не получена"
    }

    static func safeShortsReport(_ raw: [String: Any], translation: Stage,
                                 version: String? = nil, build: String? = nil) -> String? {
        // Never serialize the incoming dictionary. Every display field is explicitly typed
        // and either numeric or an allowlisted value. Rogue page keys are ignored.
        func enumeration(_ key: String, _ allowed: Set<String>) -> String? {
            guard let value = raw[key] as? String, allowed.contains(value) else { return nil }
            return value
        }
        func count(_ key: String, max: Int = 999_999) -> Int? {
            guard let value = raw[key] as? Int, value >= 0, value <= max else { return nil }
            return value
        }
        func versionLabel(_ candidate: String?) -> String {
            guard let candidate, candidate.count <= 16,
                  candidate.range(of: #"^[0-9]+(?:\.[0-9]+)*$"#, options: .regularExpression) != nil
            else { return "—" }
            return candidate
        }
        guard let stage = enumeration("stage", ["start","route","no-player","player-busy","awaiting-route","source","no-source"]),
              let source = enumeration("source", ["none","player","card","portal","textTrack"]),
              let selection = enumeration("selection", ["none","card","mobile-host","visible-video","same-origin-frame"]),
              let playback = enumeration("playback", ["none","loading","paused","playing","seeking","ended"]),
              let cards = count("cards", max: 999), let eligible = count("eligible", max: 999),
              let videos = count("videos", max: 999), let frames = count("frames", max: 999),
              let visibility = count("visiblePercent", max: 100), let captured = count("captured"),
              let queued = count("queued"), let painted = count("painted"), let rejected = count("rejected"),
              let recoveries = count("recoveries") else { return nil }
        return """
        RussianTube \(versionLabel(version)) (\(versionLabel(build))) · Shorts
        Player: \(selection); \(playback); visible \(visibility)%
        Reel tags: \(cards); video elements: \(videos); frames: \(frames); candidates: \(eligible)
        Capture: \(stage); provider: \(source)
        Translation: \(translation.rawValue)
        Cues: captured \(captured); queued \(queued); painted \(painted); rejected \(rejected)
        Recovery probes: \(recoveries)
        """
    }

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
    private var sentenceAssembler = SubtitleSentenceAssembler()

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

    private func assemble(_ cue: Cue) {
        let frame = cue.frame
        guard let assembled = sentenceAssembler.process(frame.text, at: cue.receivedAt, pending: phrase?.frame.text) else { return }
        let next = Cue(frame: Frame(epoch: frame.epoch, sequence: frame.sequence, text: assembled.phrase),
                       receivedAt: cue.receivedAt)
        if assembled.startsNew { flushPhrase() }
        if phrase == nil {
            queuePhrase(next)
        } else {
            // Anchor the entire phrase to the last snapshot accepted by the overlay.
            phrase = next
        }
        // Keep the first-snapshot deadline for rolling fragments. A finished
        // phrase need not wait for an arbitrary wall-clock pause.
        if sentenceAssembler.hasSentenceEnd(assembled.phrase) { flushPhrase() }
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
        await run(provider: AppleCaptionTranslationProvider(session: session))
    }

    @MainActor func run(prepare: @escaping () async throws -> Void,
                        translate: @escaping (String) async throws -> String) async {
        await run(provider: ClosureCaptionTranslationProvider(prepareAction: prepare, translateAction: translate))
    }

    @MainActor func run(provider: any TranslationProvider) async {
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
            try await provider.prepare()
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
                let input = CaptionTerminology.input(frame.text)
                let result: String
                if let cached = cache[input] {
                    result = cached
                } else {
                    do {
                        enginePhase = .translating
                        if stage != .displayed && stage != .translated { stage = .translating }
                        result = try await provider.translate(input)
                    } catch {
                        guard !Task.isCancelled, streamID == id else { return }
                        enginePhase = .ready
                        if epoch == frame.epoch { stage = .cueRetry }
                        continue
                    }
                    if cache.count >= 100 { cache.removeAll(keepingCapacity: true) }
                    // Only cache the provider output; the integrity guard uses the original source below.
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
                rendered = Frame(epoch: frame.epoch, sequence: frame.sequence,
                                 text: CaptionTerminology.output(result, original: frame.text))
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
        sentenceAssembler = SubtitleSentenceAssembler()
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
