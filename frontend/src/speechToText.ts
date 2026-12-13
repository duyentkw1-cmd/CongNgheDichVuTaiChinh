/**
 * speechToText.ts - Module nhận diện giọng nói & đọc nhắc lại tiếng Việt
 */

const SpeechRecognitionClass: any =
  typeof window !== 'undefined'
    ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    : null;

export const isSpeechSupported = (): boolean => Boolean(SpeechRecognitionClass);

let recognitionInstance: any = null;
let isListeningState = false;
let listenSilenceTimer: number | null = null;
let lastStopAt = 0;
let pendingStartTimer: number | null = null;

function clearListenSilenceTimer(): void {
  if (listenSilenceTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(listenSilenceTimer);
    listenSilenceTimer = null;
  }
}

function clearPendingStartTimer(): void {
  if (pendingStartTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(pendingStartTimer);
    pendingStartTimer = null;
  }
}

let activeSpeakId = 0;
let activeAudio: HTMLAudioElement | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;
let activeTimers: number[] = [];

if (typeof window !== 'undefined' && window.speechSynthesis) {
  try {
    window.speechSynthesis.getVoices();
  } catch {
    // Bỏ qua
  }
}

function clearSpeechTimers(): void {
  for (const id of activeTimers) {
    window.clearTimeout(id);
  }
  activeTimers = [];
}

/**
 * Dừng phát âm thanh nhắc lại hiện tại (nếu có) và hủy callback chờ.
 */
export function stopSpeaking(): void {
  if (typeof window === 'undefined') return;
  activeSpeakId += 1;
  clearSpeechTimers();

  if (activeAudio) {
    try {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.onplaying = null;
      activeAudio.oncanplaythrough = null;
      activeAudio.pause();
      activeAudio.src = '';
    } catch {
      // Bỏ qua lỗi khi giải phóng audio
    }
    activeAudio = null;
  }

  if (window.speechSynthesis) {
    activeUtterance = null;
    try {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // Bỏ qua
    }
  }
}

export type ListenOptions = {
  continuous?: boolean;
  silenceMs?: number;
};

/**
 * Bắt đầu kích hoạt micro và nhận diện giọng nói tiếng Việt
 */
export function startListening(
  onResult: (transcript: string, isFinal: boolean) => void,
  onError?: (error: Error | any) => void,
  onEnd?: () => void,
  options?: ListenOptions
): void {
  if (!isSpeechSupported()) {
    const err = new Error('Trình duyệt hiện tại không hỗ trợ Web Speech API. Vui lòng sử dụng Chrome, Edge hoặc Cốc Cốc.');
    if (onError) onError(err);
    return;
  }

  stopListening();

  const continuous = Boolean(options?.continuous);
  const silenceMs = options?.silenceMs ?? 1800;

  const launch = () => {
    try {
      const instance = new SpeechRecognitionClass();
      recognitionInstance = instance;
      instance.lang = 'vi-VN';
      instance.continuous = continuous;
      instance.interimResults = true;
      instance.maxAlternatives = 1;

      let latestFullText = '';

      instance.onresult = (event: any) => {
        if (recognitionInstance !== instance) return;

        if (continuous) {
          const parts: string[] = [];
          for (let i = 0; i < event.results.length; ++i) {
            const text = (event.results[i][0]?.transcript || '').trim();
            if (text) parts.push(text);
          }
          const currentText = parts.join(' ').replace(/\s+/g, ' ').trim();
          if (!currentText) return;
          latestFullText = currentText;
          onResult(currentText, false);
          clearListenSilenceTimer();
          listenSilenceTimer = window.setTimeout(() => {
            if (recognitionInstance !== instance) return;
            stopListening();
            onResult(latestFullText, true);
          }, silenceMs);
          return;
        }

        let interimTranscript = '';
        let finalTranscript = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const item = event.results[i];
          const text = item[0]?.transcript || '';
          if (item.isFinal) {
            finalTranscript += text;
          } else {
            interimTranscript += text;
          }
        }

        const currentText = (finalTranscript || interimTranscript).trim();
        const isFinal = Boolean(finalTranscript);

        if (currentText) {
          onResult(currentText, isFinal);
        }
      };

      instance.onerror = (event: any) => {
        if (recognitionInstance !== instance) return;
        clearListenSilenceTimer();
        isListeningState = false;
        recognitionInstance = null;
        lastStopAt = Date.now();
        if (onError) onError(event);
      };

      instance.onend = () => {
        if (recognitionInstance !== instance) return;
        clearListenSilenceTimer();
        isListeningState = false;
        recognitionInstance = null;
        lastStopAt = Date.now();
        if (onEnd) onEnd();
      };

      instance.start();
      isListeningState = true;
    } catch (error) {
      clearListenSilenceTimer();
      isListeningState = false;
      recognitionInstance = null;
      if (onError) onError(error);
    }
  };

  const elapsedSinceStop = Date.now() - lastStopAt;
  if (elapsedSinceStop < 140) {
    pendingStartTimer = window.setTimeout(() => {
      pendingStartTimer = null;
      launch();
    }, 140 - elapsedSinceStop);
  } else {
    launch();
  }
}

/**
 * Chủ động dừng lắng nghe thủ công
 */
export function stopListening(): void {
  clearPendingStartTimer();
  clearListenSilenceTimer();
  const current = recognitionInstance;
  recognitionInstance = null;
  isListeningState = false;
  if (current) {
    lastStopAt = Date.now();
    try {
      current.onresult = null;
      current.onerror = null;
      current.onend = null;
      if (typeof current.abort === 'function') {
        current.abort();
      } else {
        current.stop();
      }
    } catch {
      // Bỏ qua nếu đã ngắt
    }
  }
}

function getVietnameseVoice(): SpeechSynthesisVoice | undefined {
  if (typeof window === 'undefined' || !window.speechSynthesis) return undefined;
  const voices = window.speechSynthesis.getVoices();
  return voices.find(
    (v) =>
      v.lang === 'vi-VN' ||
      v.lang === 'vi_VN' ||
      v.lang.toLowerCase().startsWith('vi') ||
      /vietnam|hoaimy|namminh/i.test(v.name)
  );
}

/**
 * Phát âm thanh tiếng Việt tự nhiên (TTS)
 * - Ưu tiên voice tiếng Việt có sẵn trên trình duyệt/hệ điều hành (offline, riêng tư) nếu có,
 *   hoặc Google Translate TTS nếu máy chưa cài gói giọng tiếng Việt.
 * - Tuyệt đối không dùng giọng tiếng Anh đọc tiếng Việt.
 */
export function speakVietnamese(text: string, onEnd?: () => void): void {
  if (typeof window === 'undefined' || !text.trim()) {
    if (onEnd) onEnd();
    return;
  }

  stopSpeaking();
  const speakId = activeSpeakId;

  let hasEnded = false;
  const finish = () => {
    if (speakId !== activeSpeakId || hasEnded) return;
    hasEnded = true;
    clearSpeechTimers();
    activeAudio = null;
    if (onEnd) onEnd();
  };

  const maxPlaybackMs = Math.max(9000, text.length * 160);

  // Nếu máy có sẵn voice tiếng Việt chất lượng (ví dụ Edge HoaiMy / Chrome Google Tiếng Việt), dùng local trước
  const localViVoice = getVietnameseVoice();
  if (localViVoice) {
    fallbackSpeechSynthesis(text, speakId, maxPlaybackMs, finish, localViVoice);
    return;
  }

  // Nếu Google TTS vượt quá 200 ký tự hoặc đang offline, dùng SpeechSynthesis ngay tránh chờ timeout mạng
  if (text.length > 190 || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    fallbackSpeechSynthesis(text, speakId, maxPlaybackMs, finish);
    return;
  }

  try {
    const encoded = encodeURIComponent(text);
    const audioUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encoded}&tl=vi&client=tw-ob`;
    const audio = new Audio(audioUrl);
    activeAudio = audio;

    let playbackTimerStarted = false;
    const startPlaybackTimeout = () => {
      if (playbackTimerStarted || speakId !== activeSpeakId) return;
      playbackTimerStarted = true;
      const t = window.setTimeout(() => {
        console.warn('TTS playback timeout - gọi callback bảo vệ');
        if (activeAudio === audio) {
          try {
            audio.pause();
            audio.src = '';
          } catch {
            // Bỏ qua
          }
        }
        finish();
      }, maxPlaybackMs);
      activeTimers.push(t);
    };

    const loadTimer = window.setTimeout(() => {
      if (speakId !== activeSpeakId) return;
      try {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.src = '';
      } catch {
        // Bỏ qua
      }
      if (activeAudio === audio) activeAudio = null;
      fallbackSpeechSynthesis(text, speakId, maxPlaybackMs, finish);
    }, 1400);
    activeTimers.push(loadTimer);

    const handleFallback = () => {
      window.clearTimeout(loadTimer);
      if (speakId !== activeSpeakId) return;
      if (activeAudio === audio) activeAudio = null;
      fallbackSpeechSynthesis(text, speakId, maxPlaybackMs, finish);
    };

    audio.onended = () => {
      window.clearTimeout(loadTimer);
      finish();
    };
    audio.onerror = handleFallback;
    audio.oncanplaythrough = () => {
      window.clearTimeout(loadTimer);
      startPlaybackTimeout();
    };
    audio.onplaying = () => {
      window.clearTimeout(loadTimer);
      startPlaybackTimeout();
    };

    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise.catch(handleFallback);
    }
  } catch {
    fallbackSpeechSynthesis(text, speakId, maxPlaybackMs, finish);
  }
}

function fallbackSpeechSynthesis(
  text: string,
  speakId: number,
  maxPlaybackMs: number,
  onFinish: () => void,
  preselectedVoice?: SpeechSynthesisVoice
): void {
  if (speakId !== activeSpeakId) return;
  if (!window.speechSynthesis) {
    onFinish();
    return;
  }

  const viVoice = preselectedVoice || getVietnameseVoice();

  // Chỉ đọc bằng SpeechSynthesis nếu thực sự có voice tiếng Việt
  if (!viVoice) {
    console.warn('Máy chưa có voice tiếng Việt của Windows. Không đọc giọng tiếng Anh để tránh phát âm sai.');
    onFinish();
    return;
  }

  const wasActive = window.speechSynthesis.speaking || window.speechSynthesis.pending;
  if (wasActive) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Bỏ qua
    }
  }

  const startSpeak = () => {
    if (speakId !== activeSpeakId) return;

    let started = false;
    const startWatchdog = window.setTimeout(() => {
      if (speakId !== activeSpeakId || started) return;
      console.warn('SpeechSynthesis không bắt đầu sau 1.5s - mở mic tiếp tục.');
      activeUtterance = null;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Bỏ qua
      }
      onFinish();
    }, 1500);
    activeTimers.push(startWatchdog);

    const boundedMs = Math.max(4500, Math.min(maxPlaybackMs, Math.max(4500, text.length * 115)));
    const safetyTimer = window.setTimeout(() => {
      if (speakId !== activeSpeakId) return;
      activeUtterance = null;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Bỏ qua
      }
      onFinish();
    }, boundedMs);
    activeTimers.push(safetyTimer);

    const u = new SpeechSynthesisUtterance(text);
    activeUtterance = u;
    u.voice = viVoice;
    u.lang = 'vi-VN';
    u.rate = 1.05;
    u.onstart = () => {
      started = true;
      window.clearTimeout(startWatchdog);
    };
    u.onend = () => {
      window.clearTimeout(startWatchdog);
      window.clearTimeout(safetyTimer);
      if (activeUtterance === u) activeUtterance = null;
      onFinish();
    };
    u.onerror = () => {
      window.clearTimeout(startWatchdog);
      window.clearTimeout(safetyTimer);
      if (activeUtterance === u) activeUtterance = null;
      onFinish();
    };
    window.speechSynthesis.speak(u);
  };

  if (wasActive) {
    const t = window.setTimeout(startSpeak, 60);
    activeTimers.push(t);
  } else {
    startSpeak();
  }
}
