import SwiftUI
import Speech
import ReplayKit
import CoreMedia

// The ReplayKit callback is not the main actor. Swap and append atomically.
private final class AudioPipe: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var owner: UUID?
    func set(_ next: SFSpeechAudioBufferRecognitionRequest?, owner: UUID? = nil) {
        lock.lock(); defer { lock.unlock() }
        request = next
        self.owner = owner
    }
    func append(_ sample: CMSampleBuffer, owner: UUID) {
        lock.lock(); defer { lock.unlock() }
        guard self.owner == owner else { return }
        request?.appendAudioSampleBuffer(sample)
    }
}

@MainActor
final class SoundCaptions: ObservableObject {
    @Published private(set) var active = false
    @Published private(set) var starting = false
    @Published private(set) var capturing = false
    @Published private(set) var status = ""
    let translation = LocalCaptions()

    private let recorder = RPScreenRecorder.shared()
    private let pipe = AudioPipe()
    private let speech = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private var task: SFSpeechRecognitionTask?
    private var rotation: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var requestID = UUID()
    private var captureID = UUID()
    private var displayedEpoch: String?
    private var sequence = 0
    private var consumed = -Double.infinity
    private var receivedWords = false

    func start() async {
        guard !starting && !active else { return }
        guard recorder.isAvailable && !recorder.isRecording else {
            status = "Звук недоступен или уже идёт запись экрана."
            return
        }
        starting = true
        let id = UUID()
        captureID = id
        status = "Подтверди доступ к распознаванию речи."
        let permission = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard id == captureID else { starting = false; return }
        guard permission == .authorized, speech?.supportsOnDeviceRecognition == true,
              speech?.isAvailable == true else {
            starting = false
            stop("Локальное распознавание английского недоступно. Проверь разрешение «Распознавание речи».")
            return
        }
        // Captures the current application only. Never consume video or microphone samples.
        recorder.isMicrophoneEnabled = false
        status = "Запускаю захват звука. Подтверди системный запрос, если он появится."
        let pipe = self.pipe
        recorder.startCapture(handler: { [weak self] buffer, type, error in
            if error != nil {
                Task { @MainActor [weak self] in
                    guard let self, self.captureID == id else { return }
                    self.stop("Захват звука прервался. Попробуй снова.")
                }
            } else if type == .audioApp {
                pipe.append(buffer, owner: id)
            }
        }, completionHandler: { [weak self] error in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.captureID == id else {
                    if error == nil { self.recorder.stopCapture { _ in } }
                    self.starting = false
                    return
                }
                self.starting = false
                guard error == nil else {
                    self.stop("Не удалось начать захват звука. Проверь разрешение iOS.")
                    return
                }
                self.capturing = true
                self.active = true
                self.newPlayback()
            }
        })
    }

    func newPlayback() {
        guard active else { return }
        if let displayedEpoch { translation.invalidate(epoch: displayedEpoch) }
        displayedEpoch = nil
        receivedWords = false
        status = "Слушаю английскую речь…"
        renewRecognition()
        watchdog?.cancel()
        watchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(9))
            guard !Task.isCancelled, let self, self.active, !self.receivedWords else { return }
            self.status = "Речь пока не распознана. Проверь звук; этот плеер может не передавать аудио."
        }
    }

    private func renewRecognition() {
        guard active, let speech else { return }
        let id = UUID()
        requestID = id
        pipe.set(nil)
        task?.cancel()
        rotation?.cancel()
        sequence = 0
        consumed = -Double.infinity
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        task = speech.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor [weak self] in
                guard let self, self.active, self.requestID == id else { return }
                if let result {
                    let segments = result.bestTranscription.segments
                    let remaining = segments.filter { $0.timestamp > self.consumed }
                    // Keep a small trailing recognition window so unstable guesses are not translated.
                    let ready = Array(result.isFinal ? remaining[...] : remaining.dropLast(2))
                    if !ready.isEmpty, (result.isFinal || ready.count >= 5),
                       let last = ready.last {
                        self.consumed = last.timestamp
                        self.sequence += 1
                        self.receivedWords = true
                        self.status = "Перевожу звук"
                        let english = String(ready.map(\.substring).joined(separator: " ").prefix(420))
                        self.displayedEpoch = id.uuidString
                        self.translation.receive(epoch: id.uuidString, sequence: self.sequence, text: english)
                    }
                }
                if result?.isFinal == true {
                    self.renewRecognition()
                } else if error != nil {
                    self.stop("Распознавание речи остановилось. Включи перевод снова.")
                }
            }
        }
        pipe.set(request, owner: captureID)
        rotation = Task { [weak self] in
            try? await Task.sleep(for: .seconds(40))
            guard !Task.isCancelled, let self, self.active, self.requestID == id else { return }
            self.renewRecognition()
        }
    }

    func stop(_ reason: String = "") {
        captureID = UUID()
        active = false
        status = reason
        watchdog?.cancel()
        rotation?.cancel()
        pipe.set(nil)
        task?.cancel()
        task = nil
        translation.reset()
        displayedEpoch = nil
        if capturing {
            capturing = false
            starting = true
            recorder.stopCapture { [weak self] _ in
                Task { @MainActor [weak self] in self?.starting = false }
            }
        }
        // If iOS consent is still pending, startCapture completion shuts down any late capture.
    }
}
