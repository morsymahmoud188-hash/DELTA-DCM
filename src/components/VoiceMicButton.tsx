import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Mic, Square } from 'lucide-react';
import type { UiLang } from '../types';

interface VoiceMicButtonProps {
  lang: UiLang;
  /** Optional explicit recognition language; defaults to UI lang */
  voiceLang?: UiLang;
  variant?: 'icon' | 'hero';
  label?: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError?: (message: string) => void;
  disabled?: boolean;
  className?: string;
}

type SpeechRecInstance = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: any) => void) | null;
  onerror: ((e: any) => void) | null;
  onend: (() => void) | null;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecInstance) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, any>;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * Dual-engine bilingual voice input button (Arabic & English).
 * Uses native SpeechRecognition for instant streaming transcripts when available,
 * and seamlessly falls back to MediaRecorder + server Gemini transcription (/api/transcribe-audio).
 */
export const VoiceMicButton: React.FC<VoiceMicButtonProps> = ({
  lang,
  voiceLang,
  variant = 'icon',
  label,
  onTranscript,
  onError,
  disabled = false,
  className = '',
}) => {
  const effectiveLang = voiceLang ?? lang;
  const [status, setStatus] = useState<'idle' | 'listening' | 'transcribing'>('idle');
  const [engine, setEngine] = useState<'speech' | 'recorder' | null>(null);
  const recognitionRef = useRef<SpeechRecInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recognitionRef.current?.abort();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
  };

  const transcribeBlob = async (blob: Blob) => {
    if (!blob.size) {
      if (mountedRef.current) setStatus('idle');
      return;
    }
    if (mountedRef.current) setStatus('transcribing');
    try {
      const form = new FormData();
      const mimeType = blob.type || 'audio/webm';
      const ext = mimeType.includes('mp4')
        ? 'm4a'
        : mimeType.includes('ogg')
          ? 'ogg'
          : mimeType.includes('wav')
            ? 'wav'
            : 'webm';
      form.append('audio', blob, `question.${ext}`);
      form.append('lang', effectiveLang);

      const res = await fetch('/api/transcribe-audio', {
        method: 'POST',
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data?.error ||
            (lang === 'ar'
              ? 'تعذّر تحويل الصوت إلى نص. حاول مرة أخرى.'
              : 'Could not transcribe audio. Please try again.'),
        );
      }
      if (typeof data?.text === 'string' && data.text.trim()) {
        onTranscript(data.text.trim(), true);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : lang === 'ar'
            ? 'حدث خطأ أثناء معالجة الصوت.'
            : 'Audio transcription failed.';
      onError?.(msg);
    } finally {
      if (mountedRef.current) {
        setStatus('idle');
        setEngine(null);
      }
    }
  };

  const startRecorderFallback = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onError?.(
        lang === 'ar'
          ? 'المتصفح لا يدعم تسجيل المايك على هذا الجهاز.'
          : 'Microphone recording is not supported on this browser.',
      );
      setStatus('idle');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const preferredMime =
        typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/mp4')
              ? 'audio/mp4'
              : '';
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) chunksRef.current.push(evt.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        stopTracks();
        void transcribeBlob(blob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setEngine('recorder');
      setStatus('listening');
    } catch {
      stopTracks();
      setStatus('idle');
      setEngine(null);
      onError?.(
        lang === 'ar'
          ? 'يرجى السماح بصلاحية المايكروفون من المتصفح ثم أعد المحاولة.'
          : 'Please allow microphone access in your browser and try again.',
      );
    }
  };

  const startListening = async () => {
    if (disabled || status === 'transcribing') return;
    if (status === 'listening') {
      stopListening();
      return;
    }

    // Prefer MediaRecorder + Gemini transcription when SpeechRecognition is unavailable
    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      await startRecorderFallback();
      return;
    }

    let gotResult = false;
    let fellBack = false;
    try {
      const rec = new SpeechCtor();
      rec.lang = effectiveLang === 'ar' ? 'ar-EG' : 'en-US';
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onresult = (event: any) => {
        let finalStr = '';
        let interimStr = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const transcript = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalStr += transcript;
          } else {
            interimStr += transcript;
          }
        }
        const combined = (finalStr || interimStr).trim();
        if (combined) {
          gotResult = true;
          onTranscript(combined, Boolean(finalStr));
        }
      };

      rec.onerror = (event: any) => {
        const code = event?.error || '';
        if (code === 'not-allowed' || code === 'permission-denied') {
          onError?.(
            lang === 'ar'
              ? 'يرجى السماح بصلاحية المايكروفون من المتصفح ثم أعد المحاولة.'
              : 'Please allow microphone access in your browser and try again.',
          );
          if (mountedRef.current) {
            setStatus('idle');
            setEngine(null);
          }
          return;
        }
        // Seamless fallback to Gemini server audio transcription on browser speech service errors
        if (
          !gotResult &&
          !fellBack &&
          (code === 'network' || code === 'service-not-allowed' || code === 'language-not-supported' || code === 'audio-capture')
        ) {
          fellBack = true;
          recognitionRef.current = null;
          void startRecorderFallback();
          return;
        }
        if (mountedRef.current) {
          setStatus('idle');
          setEngine(null);
        }
      };

      rec.onend = () => {
        if (!fellBack && mountedRef.current) {
          setStatus('idle');
          setEngine(null);
        }
      };

      recognitionRef.current = rec;
      setEngine('speech');
      setStatus('listening');
      rec.start();
    } catch {
      await startRecorderFallback();
    }
  };

  const stopListening = () => {
    if (engine === 'speech' && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        recognitionRef.current.abort();
      }
    } else if (engine === 'recorder' && mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      return;
    }
    setStatus('idle');
    setEngine(null);
  };

  const isListening = status === 'listening';
  const isTranscribing = status === 'transcribing';

  const titleText = isListening
    ? lang === 'ar'
      ? 'اضغط لإيقاف التسجيل'
      : 'Click to stop recording'
    : isTranscribing
      ? lang === 'ar'
        ? 'جارٍ تحويل الصوت لنص...'
        : 'Transcribing audio...'
      : lang === 'ar'
        ? `تحدث بسؤالك (${effectiveLang === 'ar' ? 'عربي' : 'English'})`
        : `Speak your question (${effectiveLang === 'ar' ? 'Arabic' : 'English'})`;

  if (variant === 'hero') {
    return (
      <motion.button
        type="button"
        onClick={startListening}
        disabled={disabled || isTranscribing}
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.97 }}
        title={titleText}
        aria-label={titleText}
        className={`relative inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-xl font-semibold text-xs sm:text-sm transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
          isListening
            ? 'bg-rose-600 text-white border border-rose-300/70 shadow-[0_0_28px_-4px_rgba(244,63,94,0.85)]'
            : isTranscribing
              ? 'bg-blue-700/80 text-white border border-blue-300/50'
              : 'bg-gradient-to-r from-[#059669]/90 to-[#2563eb]/90 hover:from-[#10b981] hover:to-[#3b82f6] text-white border border-emerald-300/45 shadow-[0_14px_30px_-12px_rgba(16,185,129,0.65)]'
        } ${className}`}
      >
        <AnimatePresence>
          {isListening && (
            <motion.span
              initial={{ opacity: 0.65, scale: 1 }}
              animate={{ opacity: 0, scale: 1.45 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.2, repeat: Infinity, ease: 'easeOut' }}
              className="pointer-events-none absolute inset-0 rounded-xl border-2 border-rose-300"
            />
          )}
        </AnimatePresence>

        {isTranscribing ? (
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
        ) : isListening ? (
          <Square className="w-3.5 h-3.5 fill-current shrink-0" />
        ) : (
          <Mic className="w-4 h-4 shrink-0" />
        )}
        <span>
          {isTranscribing
            ? lang === 'ar'
              ? 'جارٍ التحويل...'
              : 'Transcribing...'
            : isListening
              ? lang === 'ar'
                ? 'جارٍ الاستماع — اضغط للإرسال'
                : 'Listening — tap to stop'
              : label || (lang === 'ar' ? 'اسأل بالمايك' : 'Speak Your Question')}
        </span>
      </motion.button>
    );
  }

  return (
    <button
      type="button"
      onClick={startListening}
      disabled={disabled || isTranscribing}
      title={titleText}
      aria-label={titleText}
      className={`relative inline-flex items-center justify-center w-9 h-9 rounded-xl border transition-all shrink-0 cursor-pointer disabled:opacity-45 ${
        isListening
          ? 'bg-rose-600 text-white border-rose-300/80 shadow-[0_0_22px_-3px_rgba(244,63,94,0.85)]'
          : isTranscribing
            ? 'bg-blue-700/80 text-white border-blue-300/50'
            : 'bg-white/[0.08] hover:bg-emerald-500/20 text-emerald-300 hover:text-white border-white/15 hover:border-emerald-400/60'
      } ${className}`}
    >
      <AnimatePresence>
        {isListening && (
          <motion.span
            initial={{ opacity: 0.7, scale: 1 }}
            animate={{ opacity: 0, scale: 1.55 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.15, repeat: Infinity, ease: 'easeOut' }}
            className="pointer-events-none absolute inset-0 rounded-xl border-2 border-rose-300"
          />
        )}
      </AnimatePresence>
      {isTranscribing ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : isListening ? (
        <Square className="w-3.5 h-3.5 fill-current" />
      ) : (
        <Mic className="w-4 h-4" />
      )}
    </button>
  );
};
