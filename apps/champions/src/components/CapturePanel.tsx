import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  listVideoDevices,
  listAudioDevices,
  listAudioDevicesSilent,
  openVideoStream,
  openAudioStream,
  stopStream,
  battleVideoDeviceKey,
  pickPreferredDeviceId,
  pickPreferredAudioDeviceId,
  loadSavedDeviceId,
  saveDeviceId,
  loadSavedAudioDeviceId,
  saveAudioDeviceId,
  isPreferredCaptureDevice,
  grabFrame,
  grabImageSource,
  downloadRecognizeFrame,
  classifyGetUserMediaError,
  describeCaptureSignal,
  type VideoDevice,
  type AudioDevice,
} from '../lib/videoSource';
import {
  resolveEnemyPanel,
  panelCssPercent,
  cardCssPercent,
  thumbCssPercent,
  SLOT_COUNT,
  fixtureTeamPreviewUrl,
  currentFixtureLabel,
  type RoiFineTune,
} from '../lib/recognize';
import type { EnemyFocus } from '../lib/enemyFocus';
import type { PokemonSet } from '../types';
import {
  AUTO_RECOGNIZE_TICK_MS,
  autoRecognizePhaseLabel,
  detectTeamPreviewAnchors,
  initialAutoRecognizeState,
  stepAutoRecognize,
  type AutoRecognizeState,
} from '../lib/previewAnchors';

export type CaptureSource = 'video' | 'still';
type FrameStatus = 'waiting' | 'ready' | 'interrupted';

interface Props {
  onSourceChange: (videoDeviceKey?: string) => void;
  onVideoUnavailable: () => void;
  onLivePreviewEnded: (cancelScan: boolean) => void;
  onLivePreviewObscured: () => void;
  busy: boolean;
  rosterLoading: boolean;
  /** 單幀 canvas（鏡頭或靜態選隊圖），走同一套 ROI → thumb → recognize */
  onRecognize: (canvas: HTMLCanvasElement, source: CaptureSource, fresh?: boolean) => void;
  statusText: string;
  fineTune: RoiFineTune;
  debugOverlay: boolean;
  enemyTeam: PokemonSet[];
  enemyFocus: EnemyFocus;
  autoRecognize?: boolean;
  /** When on, manual and automatic 辨認敵方隊伍 download the capture frame. */
  saveRecognizeFrames?: boolean;
}

export interface CapturePanelHandle {
  recognizeNow: () => void;
}

const VIDEO_STALL_MS = 2000;
const RECONNECT_WINDOW_MS = 30_000;
const CAMERA_DISCONNECTED = '鏡頭已中斷，請重新連接並從「來源」開啟鏡頭';

export const CapturePanel = forwardRef<CapturePanelHandle, Props>(function CapturePanel(
  {
    busy,
    rosterLoading,
    onRecognize,
    onSourceChange,
    onVideoUnavailable,
    onLivePreviewEnded,
    onLivePreviewObscured,
    statusText,
    fineTune,
    debugOverlay,
    enemyTeam,
    enemyFocus,
    autoRecognize = false,
    saveRecognizeFrames = false,
  }: Props,
  ref,
) {
  const sourceMenu = useRef<HTMLDetailsElement>(null);
  const closeSources = useCallback(() => { if (sourceMenu.current) sourceMenu.current.open = false; }, []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stillImgRef = useRef<HTMLImageElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoStateRef = useRef<AutoRecognizeState>(initialAutoRecognizeState());
  const videoScanHadPreview = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const videoReadyRef = useRef(false);
  const videoRequestRef = useRef<AbortController | null>(null);
  const captureCardId = useRef('');
  const [waitingForCard, setWaitingForCard] = useState('');
  const deviceRefresh = useRef(0);
  const audioRequestRef = useRef<AbortController | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const stillUrlRef = useRef<string | null>(null);
  const presentedStreamRef = useRef<MediaStream | null>(null);
  const videoDeviceKeyRef = useRef<string | undefined>(undefined);
  const [devices, setDevices] = useState<VideoDevice[]>([]);
  const [audioDevices, setAudioDevices] = useState<AudioDevice[]>([]);
  const [deviceId, setDeviceId] = useState(() => loadSavedDeviceId() || '');
  const [audioDeviceId, setAudioDeviceId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [audioStatus, setAudioStatus] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [live, setLive] = useState(false);
  const [frameStatus, setFrameStatus] = useState<FrameStatus>('waiting');
  const [signalMeta, setSignalMeta] = useState('');
  const [listen, setListen] = useState(false);
  const [stillUrl, setStillUrl] = useState<string | null>(null);
  const [stillReady, setStillReady] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [autoPhase, setAutoPhase] = useState<AutoRecognizeState['phase']>('idle');
  const [fullscreen, setFullscreen] = useState(false);

  const panel = useMemo(() => resolveEnemyPanel(fineTune), [fineTune]);
  const panelPct = useMemo(() => panelCssPercent(panel), [panel]);
  const framesOk = frameStatus === 'ready';
  const hasValidFrames = framesOk || (!!stillUrl && stillReady);
  const canRecognize = hasValidFrames && !rosterLoading && !busy;
  const trackLive = live;

  const selectedVideo = devices.find((d) => d.deviceId === (deviceId || devices[0]?.deviceId));

  const revokeStill = useCallback(() => {
    if (stillUrlRef.current) {
      URL.revokeObjectURL(stillUrlRef.current);
      stillUrlRef.current = null;
    }
    setStillUrl(null);
    setStillReady(false);
  }, []);

  const stopListen = useCallback(() => {
    audioRequestRef.current?.abort();
    audioRequestRef.current = null;
    const stream = audioStreamRef.current;
    audioStreamRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
    stopStream(stream);
  }, []);

  const disconnect = useCallback(() => {
    setWaitingForCard('');
    captureCardId.current = '';
    videoRequestRef.current?.abort();
    videoRequestRef.current = null;
    const stream = streamRef.current;
    streamRef.current = null;
    presentedStreamRef.current = null;
    videoDeviceKeyRef.current = undefined;
    videoReadyRef.current = false;
    if (stream) onVideoUnavailable();
    if (videoRef.current) videoRef.current.srcObject = null;
    stopStream(stream);
    setConnecting(false);
    setLive(false);
    setFrameStatus('waiting');
    setSignalMeta('');
  }, [onVideoUnavailable]);

  useEffect(() => {
    if (!live) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    const track = stream?.getVideoTracks()[0];
    if (!video || !stream || !track) return;
    let previousFrames: number | undefined;
    let lastFrameAt = performance.now();
    let needsFreshFrame = false;

    const reportStatus = (status: FrameStatus) => {
      const wasReady = videoReadyRef.current;
      videoReadyRef.current = status === 'ready';
      if (wasReady && !videoReadyRef.current) onVideoUnavailable();
      setFrameStatus(status);
    };
    const onEnded = () => {
      if (streamRef.current !== stream) return;
      const card = presentedStreamRef.current === stream ? captureCardId.current : '';
      disconnect();
      setWaitingForCard(card);
      setError(card ? null : CAMERA_DISCONNECTED);
    };
    const update = (event?: Event) => {
      if (streamRef.current !== stream) return;
      if (track.readyState === 'ended') {
        onEnded();
        return;
      }
      const quality = video.getVideoPlaybackQuality?.();
      const frames = quality && quality.totalVideoFrames > 0
        ? quality.totalVideoFrames - quality.droppedVideoFrames
        : undefined;
      if (previousFrames !== frames) {
        previousFrames = frames;
        lastFrameAt = performance.now();
        needsFreshFrame = false;
      }
      if (track.muted) {
        needsFreshFrame = frames !== undefined;
        reportStatus('interrupted');
        return;
      }
      // Frames counted before the unmute event may still belong to the interruption.
      if (event?.type === 'unmute' && frames !== undefined) needsFreshFrame = true;
      if (document.hidden) return;
      if (frames !== undefined && performance.now() - lastFrameAt >= VIDEO_STALL_MS) {
        needsFreshFrame = true;
      }
      const ready = !video.paused && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 && video.videoHeight > 0;
      const noInitialFrame = !ready && performance.now() - lastFrameAt >= VIDEO_STALL_MS;
      reportStatus(needsFreshFrame || noInitialFrame ? 'interrupted' : ready ? 'ready' : 'waiting');
      if (ready && !needsFreshFrame) {
        if (presentedStreamRef.current !== stream) {
          presentedStreamRef.current = stream;
          revokeStill();
          onSourceChange(videoDeviceKeyRef.current);
          closeSources();
        }
        setSignalMeta(describeCaptureSignal(video, track));
      }
    };
    const onVisibilityChange = () => {
      lastFrameAt = performance.now();
      update();
    };
    track.addEventListener('ended', onEnded);
    track.addEventListener('mute', update);
    track.addEventListener('unmute', update);
    video.addEventListener('loadeddata', update);
    video.addEventListener('playing', update);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const id = window.setInterval(update, 400);
    update();
    return () => {
      track.removeEventListener('ended', onEnded);
      track.removeEventListener('mute', update);
      track.removeEventListener('unmute', update);
      video.removeEventListener('loadeddata', update);
      video.removeEventListener('playing', update);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(id);
    };
  }, [closeSources, disconnect, live, onSourceChange, onVideoUnavailable, revokeStill]);

  const refreshDevices = useCallback(async () => {
    const revision = ++deviceRefresh.current;
    const videoList = await listVideoDevices();
    if (revision !== deviceRefresh.current) return;
    setDevices(videoList.filter((device) => device.deviceId));
    const audioList = await listAudioDevicesSilent();
    if (revision !== deviceRefresh.current) return;
    setAudioDevices(audioList);
    const activeId = streamRef.current?.getVideoTracks()[0]?.getSettings().deviceId;
    if (activeId && videoList.some((device) => device.deviceId === activeId && isPreferredCaptureDevice(device.label))) {
      captureCardId.current = activeId;
    }
    const videoId = activeId || pickPreferredDeviceId(videoList, loadSavedDeviceId());
    const videoGroup = videoList.find((device) => device.deviceId === videoId)?.groupId;
    setAudioDeviceId((prev) =>
      pickPreferredAudioDeviceId(audioList, prev || loadSavedAudioDeviceId(), videoGroup),
    );
  }, []);

  useEffect(() => {
    void refreshDevices();
    const onDevicesChanged = () => {
      void refreshDevices();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevicesChanged);

    return () => {
      deviceRefresh.current++;
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDevicesChanged);
      videoRequestRef.current?.abort();
      videoRequestRef.current = null;
      stopStream(streamRef.current);
      streamRef.current = null;
      presentedStreamRef.current = null;
      stopListen();
      if (stillUrlRef.current) {
        URL.revokeObjectURL(stillUrlRef.current);
        stillUrlRef.current = null;
      }
    };
  }, [refreshDevices, stopListen]);

  function onDeviceChange(id: string) {
    setWaitingForCard('');
    setDeviceId(id);
    saveDeviceId(id);
  }

  function onAudioDeviceChange(id: string) {
    setAudioDeviceId(id);
    saveAudioDeviceId(id);
  }

  function loadStillFile(file: File | undefined | null) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('請選擇圖片檔（image/*）');
      return;
    }
    // 靜態圖覆寫預覽，直到使用者重新開啟鏡頭
    disconnect();

    revokeStill();
    const url = URL.createObjectURL(file);
    stillUrlRef.current = url;
    setStillUrl(url);
    onSourceChange();
    closeSources();
    setStillReady(false);
    setError(null);
  }

  /** 載入內建 Team Preview 測試圖（最新實機畫面） */
  function loadFixtureStill() {
    disconnect();
    revokeStill();
    // 非 blob URL，revokeStill 不會誤撤銷
    const label = currentFixtureLabel();
    setStillUrl(fixtureTeamPreviewUrl(true));
    onSourceChange();
    closeSources();
    setStillReady(false);
    setError(null);
    console.info('[fixtures] loaded', label);
  }

  const connect = useCallback(async (requestedId: string) => {
    if (videoRequestRef.current || streamRef.current) return;
    setWaitingForCard('');
    const request = new AbortController();
    videoRequestRef.current = request;
    setConnecting(true);
    setError(null);
    try {
      const stream = await openVideoStream(requestedId || undefined, request.signal);
      const video = videoRef.current;
      if (request.signal.aborted || !video) {
        stopStream(stream);
        return;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track && isPreferredCaptureDevice(track.label)) captureCardId.current = track.getSettings().deviceId || '';
      const videoDeviceKey = await battleVideoDeviceKey(track?.getSettings().deviceId);
      if (request.signal.aborted) return;
      if (track?.readyState !== 'live') {
        disconnect();
        setError(CAMERA_DISCONNECTED);
        return;
      }
      videoDeviceKeyRef.current = videoDeviceKey;
      video.srcObject = stream;
      setLive(true);
      setConnecting(false);
      void refreshDevices();
      await video.play();
    } catch (e) {
      if (!request.signal.aborted) {
        disconnect();
        setError(classifyGetUserMediaError(e, 'video'));
      }
    } finally {
      if (videoRequestRef.current === request) {
        videoRequestRef.current = null;
        setConnecting(false);
      }
    }
  }, [disconnect, refreshDevices]);

  useEffect(() => {
    if (!waitingForCard) return;
    let stopped = false;
    let sawRemoval = false;
    let checking = false;
    const deadline = performance.now() + RECONNECT_WINDOW_MS;
    const check = async () => {
      if (stopped || checking || document.hidden) return;
      checking = true;
      try {
        // A failed enumeration or an ended track alone does not prove a USB removal.
        const inputs = await navigator.mediaDevices.enumerateDevices();
        if (stopped || document.hidden || performance.now() >= deadline) return;
        const card = inputs.find((input) => input.kind === 'videoinput' && input.deviceId === waitingForCard);
        if (!card) sawRemoval = true;
        else if (sawRemoval && isPreferredCaptureDevice(card.label)) {
          stopped = true;
          void connect(waitingForCard);
        }
      } catch {
        // A device list can be temporarily unavailable during USB changes.
      } finally {
        checking = false;
      }
    };
    const expire = window.setTimeout(() => {
      if (stopped) return;
      stopped = true;
      setWaitingForCard('');
      setError(CAMERA_DISCONNECTED);
    }, RECONNECT_WINDOW_MS);
    const poll = window.setInterval(check, 1000);
    navigator.mediaDevices.addEventListener('devicechange', check);
    void check();
    return () => {
      stopped = true;
      window.clearInterval(poll);
      window.clearTimeout(expire);
      navigator.mediaDevices.removeEventListener('devicechange', check);
    };
  }, [waitingForCard, connect]);

  function failListen(message: string) {
    stopListen();
    setListen(false);
    setAudioStatus(message);
  }

  async function startListen(id: string, discover = false) {
    stopListen();
    const request = new AbortController();
    audioRequestRef.current = request;
    setListen(true);
    setAudioStatus(null);
    try {
      if (discover && (audioDevices.length === 0 || audioDevices.every((d) => d.label.startsWith('音訊輸入')))) {
        const devices = await listAudioDevices();
        if (request.signal.aborted) return;
        setAudioDevices(devices);
        if (devices.length === 0) {
          failListen(classifyGetUserMediaError(undefined, 'audio'));
          return;
        }
        id = pickPreferredAudioDeviceId(devices, id || loadSavedAudioDeviceId(), selectedVideo?.groupId);
        setAudioDeviceId(id);
      }

      const stream = await openAudioStream(id || undefined);
      const audio = audioRef.current;
      if (request.signal.aborted || !audio) {
        stopStream(stream);
        return;
      }
      audioStreamRef.current = stream;
      const onEnded = () => failListen('音訊來源已中斷，請重新開啟監聽。');
      const track = stream.getAudioTracks()[0];
      if (track?.readyState !== 'live') {
        onEnded();
        return;
      }
      track.addEventListener('ended', onEnded, { signal: request.signal, once: true });
      audio.srcObject = stream;
      audio.muted = false;
      audio.volume = 1;
      await audio.play();
      if (request.signal.aborted) return;
      if (id) saveAudioDeviceId(id);
    } catch (e) {
      if (!request.signal.aborted) failListen(classifyGetUserMediaError(e, 'audio'));
    }
  }

  function onListenChange(next: boolean) {
    if (next) {
      void startListen(audioDeviceId, true);
    } else {
      stopListen();
      setListen(false);
      setAudioStatus(null);
    }
  }

  async function onAudioSelect(id: string) {
    onAudioDeviceChange(id);
    if (listen) {
      await startListen(id);
    }
  }

  const getLiveFrameSource = useCallback(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    const track = stream?.getVideoTracks()[0];
    if (!videoReadyRef.current || !video || video.srcObject !== stream ||
        track?.readyState !== 'live' || track.muted ||
        video.paused || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
      return null;
    }
    return video;
  }, []);

  const handleRecognize = useCallback((fresh = false) => {
    if (!canRecognize) return;
    let source: CaptureSource;
    let canvas: HTMLCanvasElement;
    if (stillUrl && stillImgRef.current?.naturalWidth) {
      const img = stillImgRef.current;
      canvas = grabImageSource(img, img.naturalWidth, img.naturalHeight);
      source = 'still';
    } else {
      const video = getLiveFrameSource();
      if (!video) return;
      canvas = grabFrame(video);
      source = 'video';
    }
    videoScanHadPreview.current = source === 'video' &&
      (fresh || detectTeamPreviewAnchors(canvas, canvas.width, canvas.height) === true);
    if (saveRecognizeFrames) downloadRecognizeFrame(canvas);
    onRecognize(canvas, source, fresh);
  }, [canRecognize, getLiveFrameSource, onRecognize, saveRecognizeFrames, stillUrl]);

  useImperativeHandle(ref, () => ({ recognizeNow: handleRecognize }), [handleRecognize]);

  useEffect(() => {
    autoStateRef.current = initialAutoRecognizeState();
    setAutoPhase('idle');
  }, [stillUrl, hasValidFrames, autoRecognize]);

  useEffect(() => {
    const watchVideoScan = busy && !stillUrl && videoScanHadPreview.current;
    if ((!autoRecognize && !watchVideoScan) || !hasValidFrames || rosterLoading) return;
    const id = window.setInterval(() => {
      let previewVisible: boolean | null;
      if (stillUrl && stillImgRef.current?.naturalWidth) {
        const img = stillImgRef.current;
        previewVisible = detectTeamPreviewAnchors(img, img.naturalWidth, img.naturalHeight);
      } else {
        const video = getLiveFrameSource();
        if (!video) return;
        previewVisible = detectTeamPreviewAnchors(video, video.videoWidth, video.videoHeight);
      }
      if (previewVisible === null) {
        if (!stillUrl) onLivePreviewObscured();
        if (!busy) {
          autoStateRef.current = initialAutoRecognizeState();
          setAutoPhase('idle');
        } else if (autoStateRef.current.missStreak) {
          autoStateRef.current = { ...autoStateRef.current, missStreak: 0 };
        }
        return;
      }
      const { next, fire, previewEnded } = stepAutoRecognize(autoStateRef.current, previewVisible, busy);
      autoStateRef.current = next;
      setAutoPhase(next.phase);
      if (previewEnded && !stillUrl) onLivePreviewEnded(videoScanHadPreview.current);
      if (fire && autoRecognize) handleRecognize(true);
    }, AUTO_RECOGNIZE_TICK_MS);
    return () => window.clearInterval(id);
  }, [autoRecognize, busy, getLiveFrameSource, handleRecognize, hasValidFrames, stillUrl, onLivePreviewEnded, onLivePreviewObscured, rosterLoading]);

  useEffect(() => {
    const onFs = () => {
      const el = previewRef.current;
      setFullscreen(!!el && document.fullscreenElement === el);
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  async function toggleFullscreen() {
    const el = previewRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      /* user gesture / browser policy */
    }
  }

  function onPreviewDragOver(e: DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  }

  function onPreviewDragLeave(e: DragEvent) {
    e.preventDefault();
    setDragOver(false);
  }

  function onPreviewDrop(e: DragEvent) {
    e.preventDefault();
    setDragOver(false);
    loadStillFile(e.dataTransfer.files?.[0]);
  }

  const statusLabel = stillUrl && stillReady
    ? '靜態圖'
    : framesOk
      ? '擷取中'
      : frameStatus === 'interrupted'
        ? '畫面中斷'
        : trackLive || connecting
          ? '連接中'
          : '未連接';

  return (
    <section className="panel panel--capture">
      <header className="capture-bar">
        <span className={`status-pill ${hasValidFrames ? 'is-on' : ''}`} title={signalMeta || statusLabel}>{statusLabel}</span>
        <span className="capture-result" role="status" title={autoRecognize ? autoRecognizePhaseLabel(autoPhase) : undefined}>
          {busy ? '辨認中…' : statusText}
        </span>
        <details ref={sourceMenu} className="capture-sources"
          onKeyDown={e => {
            if (e.key === 'Escape') {
              closeSources();
              sourceMenu.current?.querySelector('summary')?.focus();
            }
          }}
          onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeSources(); }}
        >
          <summary className="btn btn--ghost">來源</summary>
          <div className="capture-sources__menu">
            <div className="capture-toolbar">
              <select
                value={deviceId}
                disabled={connecting}
                onChange={(e) => onDeviceChange(e.target.value)}
                aria-label="選擇攝影機（優先 GC551／AVerMedia）"
              >
                <option value="">自動（GC551 → OBS → 預設）</option>
                {deviceId && !selectedVideo && (
                  <option value={deviceId}>已選攝影機（目前未列出）</option>
                )}
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {isPreferredCaptureDevice(d.label) ? `★ ${d.label}` : d.label}
                  </option>
                ))}
              </select>
              {connecting ? (
                <button type="button" className="btn btn--ghost" onClick={disconnect}>取消連接</button>
              ) : !live ? (
                <button type="button" className="btn btn--ghost" onClick={() => void connect(deviceId)}>
                  開啟鏡頭
                </button>
              ) : (
                <button type="button" className="btn btn--ghost" onClick={disconnect}>
                  關閉鏡頭
                </button>
              )}
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => fileInputRef.current?.click()}
              >
                載入靜態選隊圖
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={loadFixtureStill}
                title="循環載入 public/fixtures/team-preview-test-1.jpg～test-4.jpg"
              >
                載入測試圖
              </button>
            </div>

            {devices.length === 0 && !live && (
              <p className="capture-signal">按「開啟鏡頭」後，瀏覽器可能要求權限以顯示擷取裝置。</p>
            )}

            {audioDevices.length > 0 ? (
              <div className="capture-toolbar capture-toolbar--audio">
                <label className="capture-audio-label" htmlFor="capture-audio-select">
                  擷取音訊
                </label>
                <select
                  id="capture-audio-select"
                  value={audioDeviceId}
                  onChange={(e) => void onAudioSelect(e.target.value)}
                  aria-label="擷取音訊"
                >
                  {audioDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {isPreferredCaptureDevice(d.label) ? `★ ${d.label}` : d.label}
                    </option>
                  ))}
                </select>
                <label className="capture-listen">
                  <input
                    type="checkbox"
                    checked={listen}
                    onChange={(e) => void onListenChange(e.target.checked)}
                  />
                  監聽擷取音訊
                </label>
              </div>
            ) : null}
            {signalMeta && <p className="capture-signal">{signalMeta}</p>}
          </div>
        </details>
        <button type="button" className="btn btn--primary" aria-label="辨認敵方隊伍" disabled={!canRecognize} onClick={() => handleRecognize()}>
          辨認
        </button>
      </header>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          loadStillFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      <audio ref={audioRef} hidden playsInline />

      <div
        ref={previewRef}
        className={`capture-preview capture-preview--16x9${dragOver ? ' is-dragover' : ''}${fullscreen ? ' is-fullscreen' : ''}`}
        onDragOver={onPreviewDragOver}
        onDragLeave={onPreviewDragLeave}
        onDrop={onPreviewDrop}
      >
        <div className="capture-preview__frame">
          <video
            ref={videoRef}
            muted
            playsInline
            className="capture-preview__video"
            hidden={!live || !!stillUrl}
          />
          {stillUrl && (
            <img
              ref={stillImgRef}
              src={stillUrl}
              alt="靜態選隊圖預覽"
              className="capture-preview__still"
              onLoad={() => setStillReady(true)}
              onError={() => {
                setStillReady(false);
                setError('靜態圖載入失敗');
                revokeStill();
              }}
            />
          )}
          {!hasValidFrames && !trackLive && (
            <div className="capture-preview__placeholder">
              <p>從「來源」開啟鏡頭，或拖入截圖</p>
            </div>
          )}
          {trackLive && !framesOk && !stillUrl && (
            <div className="capture-preview__placeholder">
              <p>{frameStatus === 'interrupted' ? '擷取畫面中斷，等待恢復…' : '已連接 · 等待畫面…'}</p>
            </div>
          )}
          {hasValidFrames && enemyTeam.map((pokemon, slot) => {
            if (!pokemon.identified) return null;
            const box = cardCssPercent(panel, slot);
            return (
              <button
                key={pokemon.id}
                type="button"
                className={`capture-slot${enemyFocus.active === slot ? ' is-linked' : ''}`}
                aria-label={`對照敵方 ${pokemon.species}`}
                aria-pressed={enemyFocus.pinned === slot}
                onPointerEnter={e => { if (e.pointerType === 'mouse') enemyFocus.hover(slot); }}
                onPointerLeave={() => enemyFocus.hover(null)}
                onClick={() => enemyFocus.pin(slot)}
                style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}
              />
            );
          })}
          {/* ROI 除錯疊加：綠面板／紅槽／黃縮圖（關閉時全部隱藏，含綠框）；座標相對 16:9 __frame */}
          {debugOverlay && (
            <>
              <div
                className="capture-preview__roi capture-preview__roi--panel"
                style={{
                  left: `${panelPct.left}%`,
                  top: `${panelPct.top}%`,
                  width: `${panelPct.width}%`,
                  height: `${panelPct.height}%`,
                }}
                title="敵方面板 ROI"
              />
              {Array.from({ length: SLOT_COUNT }, (_, slot) => {
                const c = cardCssPercent(panel, slot);
                const t = thumbCssPercent(panel, slot);
                return (
                  <div key={slot}>
                    <div
                      className="capture-preview__roi capture-preview__roi--slot"
                      style={{
                        left: `${c.left}%`,
                        top: `${c.top}%`,
                        width: `${c.width}%`,
                        height: `${c.height}%`,
                      }}
                    />
                    <div
                      className="capture-preview__roi capture-preview__roi--thumb"
                      style={{
                        left: `${t.left}%`,
                        top: `${t.top}%`,
                        width: `${t.width}%`,
                        height: `${t.height}%`,
                      }}
                      title={`槽 ${slot + 1} 縮圖`}
                    />
                  </div>
                );
              })}
            </>
          )}
        </div>
        {dragOver && (
          <div className="capture-preview__drop-hint" aria-hidden>
            放開以載入靜態選隊圖
          </div>
        )}
        <button
          type="button"
          className="capture-preview__fs"
          onClick={() => void toggleFullscreen()}
          title={fullscreen ? '離開全螢幕' : '擷取預覽全螢幕'}
          aria-pressed={fullscreen}
          aria-label={fullscreen ? '離開全螢幕' : '擷取預覽全螢幕'}
        >
          {fullscreen ? '退出' : '全螢幕'}
        </button>
      </div>
      <div role="status">
        {waitingForCard && (
          <p className="capture-signal">
            擷取卡已中斷，30 秒內插回同一張卡會自動重連。
            <button type="button" className="btn btn--ghost" onClick={disconnect}>取消重連</button>
          </p>
        )}
        {error && <p className="error-text">{error}</p>}
        {frameStatus === 'interrupted' && (
          <p className="error-text">
            {stillUrl && stillReady ? '鏡頭暫無畫面，仍可使用目前的靜態圖。' : '擷取畫面中斷，恢復後可再次辨認。'}
          </p>
        )}
        {audioStatus && <p className="error-text">{audioStatus}</p>}
      </div>
    </section>
  );
});
