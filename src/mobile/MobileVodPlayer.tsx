import { checkCompletion } from '../core/watched';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Captions, Download, Expand, FastForward, Maximize, Minimize, Pause, Play, Rewind, Shrink, X } from 'lucide-react';
import { api } from '../core/api';
import type { VodPlayRequest } from '../core/types';
import type { SubtitleContext, SubtitleFile } from '../core/subtitles';
import { downloadSourceKey } from '../core/downloads';
import { rememberSubtitle } from '../core/vodSubtitleMemory';
import { VodSubtitles } from '../core/components/VodSubtitles';
import type { StreamFormat } from '../core/stream';
import { cn } from '../core/utils';
import { formatClock, loadProgress, saveProgress } from '../core/vodProgress';
import { VideoSurface, VideoSurfaceHandle } from '../core/components/VideoSurface';
import { useBackHandler } from './useBackHandler';
import { safePadding } from './safeArea';
import { useVideoFit } from './useVideoFit';
import { useFullscreen } from './useFullscreen';

export interface VodPlayback {
  context: SubtitleContext;
  subscriptionId?: number;
  request?: VodPlayRequest;
  downloadId?: string;
  subtitle?: SubtitleFile | null;
  subtitleLabel?: string;
  subtitleDelay?: number;
  title: string;
  url: string;
  format: StreamFormat;
  /** Resume map key (see progressKey). */
  key: string;
}

interface Props {
  playback: VodPlayback;
  onClose: () => void;
  onStatus: (status: string) => void;
}

const SEEK_SECONDS = 10;
const BAR_HIDE_MS = 4000;

/**
 * Full-screen movie / episode player. Touch: the video's own controls. TV remote: OK pauses or resumes,
 * Left / Right seek 10 seconds (Rewind / Fast-forward keys 30 seconds), Back closes. The position is saved for resuming.
 */
export function MobileVodPlayer({ playback, onClose, onStatus }: Props) {
  const surfaceRef = useRef<VideoSurfaceHandle | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [barVisible, setBarVisible] = useState(true);
  const [paused, setPaused] = useState(false);
  const [position, setPosition] = useState<{ time: number; duration: number } | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const restoringFocus = useRef(false);
  const [initialTime] = useState(() => loadProgress()[playback.key]?.time);

  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  const [subtitle, setSubtitle] = useState(playback.subtitle ?? null);
  const [subtitleLabel, setSubtitleLabel] = useState(playback.subtitleLabel ?? '');
  const [delay, setDelay] = useState(playback.subtitleDelay ?? 0);
  const [busy, setBusy] = useState(false);
  const saveSubtitle = async (file: SubtitleFile | null, label: string, value: number) => {
    rememberSubtitle(playback.key, file, label, value);
    const list = await api.downloadList();
    const saved = list.find(entry => playback.downloadId ? entry.id === playback.downloadId : entry.sourceKey === downloadSourceKey(playback.subscriptionId!, playback.request!) && ['complete', 'downloading'].includes(entry.status));
    if (saved) await api.downloadSetSubtitle(saved.id, file?.id ?? null, label, value);
  };
  useBackHandler(true, onClose);
  useBackHandler(subtitlesOpen, () => setSubtitlesOpen(false));
  const [fit, toggleFit] = useVideoFit();
  // The video already fills the screen; the button turns it to landscape so a film uses the whole width.
  const { fullscreen, toggle: toggleFullscreen } = useFullscreen();

  const showBar = useCallback(() => {
    if (restoringFocus.current) return;
    setBarVisible(true);
    window.clearTimeout(hideTimer.current);
    if (subtitlesOpen) return;
    hideTimer.current = window.setTimeout(() => {
      // Editing the delay keeps the keyboard and field available. A focused button
      // must not pin the controls on screen after a touch or remote action.
      if (controlsRef.current?.contains(document.activeElement)) {
        if (document.activeElement?.matches('input, select, textarea')) return;
        restoringFocus.current = true;
        rootRef.current?.focus({ preventScroll: true });
        restoringFocus.current = false;
      }
      setBarVisible(false);
    }, BAR_HIDE_MS);
  }, [subtitlesOpen]);

  useEffect(() => {
    showBar();
    return () => window.clearTimeout(hideTimer.current);
  }, [showBar]);

  useEffect(() => { rootRef.current?.focus(); }, []);

  // Pause when the app goes to the background; the position is kept.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && !paused) {
        surfaceRef.current?.togglePause();
        setPaused(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [paused]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (subtitlesOpen || target?.matches('input, select, textarea')) return;
      if (target?.tagName === 'BUTTON' && event.key === 'Enter') return;
      const seek = (seconds: number) => {
        const time = surfaceRef.current?.seekBy(seconds);
        if (time !== undefined) setPosition((prev) => (prev ? { ...prev, time } : prev));
      };
      switch (event.key) {
        case 'Enter':
        case ' ':
        case 'MediaPlayPause':
          setPaused(surfaceRef.current?.togglePause() ?? false);
          break;
        case 'ArrowLeft':
          seek(-SEEK_SECONDS);
          break;
        case 'ArrowRight':
          seek(SEEK_SECONDS);
          break;
        case 'MediaRewind':
          seek(-30);
          break;
        case 'MediaFastForward':
          seek(30);
          break;
        case 'ArrowUp':
        case 'ArrowDown':
          break;
        default:
          return;
      }
      showBar();
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [subtitlesOpen, showBar]);

  const progressPercent = position && position.duration > 0 ? (position.time / position.duration) * 100 : 0;

  return (
    <div ref={rootRef} tabIndex={-1} data-nav-scope className="fixed inset-0 z-50 bg-black text-white outline-none" onPointerDown={showBar} onClick={showBar} onFocus={showBar} onBlur={showBar}>
      <VideoSurface
        ref={surfaceRef}
        src={playback.url}
        externalSubtitle={subtitle}
        subtitleDelay={delay}
        format={playback.format}
        compact
        allowFullscreen={false}
        fit={fit}
        autoRestart={false}
        initialTime={initialTime}
        onProgress={(time, duration, flush) => {
          saveProgress(playback.key, time, duration, flush);
          checkCompletion(playback.context, time, duration);
          setPosition({ time, duration });
        }}
        onStatus={(message) => {
          if (!message.startsWith('Playback started')) onStatus(message);
        }}
        onUnsupported={() => onStatus(`${playback.title} uses a video or audio format this device cannot play.`)}
        className="min-h-0 rounded-none border-0 shadow-none"
      />
      <div
        ref={controlsRef}
        aria-label="Playback controls"
        aria-hidden={!barVisible}
        inert={!barVisible}
        className={cn(
          'pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/85 to-transparent transition-opacity duration-300',
          barVisible ? 'opacity-100' : 'opacity-0',
        )}
        style={{ ...safePadding('1rem'), paddingBottom: '3rem' }}
      >
        <div className={cn('flex items-center gap-3', barVisible && 'pointer-events-auto')}>
          <button type="button" onClick={onClose} className="rounded-full bg-white/10 p-2" aria-label="Close player">
            <X size={20} />
          </button>
          <div className="min-w-0 flex-1 truncate text-base font-black">{playback.title}</div>
          <button type="button" onClick={toggleFit} className="rounded-full bg-white/10 p-2" aria-label={fit === 'cover' ? 'Fit the whole picture' : 'Fill the screen'}>
            {fit === 'cover' ? <Shrink size={20} /> : <Expand size={20} />}
          </button>
          <button type="button" onClick={toggleFullscreen} className="rounded-full bg-white/10 p-2" aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
            {fullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
          </button>
        </div>
        <div className={cn('mt-3 flex flex-wrap items-center gap-2 text-xs', barVisible && 'pointer-events-auto')}>
          <button className="btn-secondary" onClick={() => setSubtitlesOpen(true)}><Captions size={18} /> Subtitles</button>
          {playback.downloadId ? <span>Playing offline</span> : playback.request && <button className="btn-secondary" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              const entry = await api.downloadStart({ subscriptionId: playback.subscriptionId!, request: playback.request!, title: playback.title, context: playback.context, subtitleId: subtitle?.id ?? null, subtitleLabel, subtitleDelay: delay });
              await api.downloadSetSubtitle(entry.id, subtitle?.id ?? null, subtitleLabel, delay);
              onStatus('Download started. Keep TuxPlayerX open until it finishes.');
            } catch (error) { onStatus(String(error)); }
            finally { setBusy(false); }
          }}><Download size={18} /> Download for later</button>}
          {subtitle && <label>Delay (seconds; + = later) <input aria-label="Subtitle delay in seconds" className="w-20 rounded bg-slate-800 p-2" type="number" min={-600} max={600} step={0.1} value={delay} onChange={event => {
            const value = Number(event.target.value);
            if (Number.isFinite(value) && Math.abs(value) <= 600) {
              setDelay(value);
              void saveSubtitle(subtitle, subtitleLabel, value).catch(error => onStatus(String(error)));
            }
          }} /></label>}
        </div>
        {position && (
          <div className="mt-3 flex items-center gap-3 text-xs text-slate-300">
            <span className="flex items-center gap-1">
              {paused ? <Pause size={14} /> : <Play size={14} />}
              {formatClock(position.time)} / {formatClock(position.duration)}
            </span>
            <span className="h-1 flex-1 overflow-hidden rounded bg-white/20">
              <span className="block h-full bg-cyan-400" style={{ width: `${progressPercent}%` }} />
            </span>
            <span className="hidden items-center gap-1 sm:flex">
              <Rewind size={14} /> <FastForward size={14} /> {SEEK_SECONDS}s
            </span>
          </div>
        )}
      </div>
      {subtitlesOpen && <div className="absolute inset-0 z-[60]" style={safePadding('0.5rem')}><VodSubtitles context={playback.context} selected={subtitle} onClose={() => setSubtitlesOpen(false)} onSelect={(file, label) => {
        setSubtitle(file); setSubtitleLabel(label); setDelay(0);
        void saveSubtitle(file, label, 0).catch(error => onStatus(String(error)));
      }} /></div>}
    </div>
  );
}
