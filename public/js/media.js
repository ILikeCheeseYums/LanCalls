const QUALITY_PRESETS = {
  sd: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } },
  hd: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
  fhd: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } },
};

/**
 * Manages local camera, microphone, screen sharing, and audio-level monitoring.
 */
export class MediaController {
  constructor() {
    this.cameraStream = null;
    this.screenStream = null;
    this.audioEnabled = true;
    this.videoEnabled = true;
    this.screenSharing = false;
    this.quality = 'hd';
    this.selectedCameraId = '';
    this.selectedMicId = '';

    this.audioCtx = null;
    this.monitors = new Map();
  }

  /**
   * Initialize local camera/mic with graceful fallback to audio-only or observer mode.
   * @returns {Promise<{ status: 'ok'|'audio-only'|'blocked'|'unavailable', message: string }>}
   */
  async initLocalMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.audioEnabled = false;
      this.videoEnabled = false;
      return {
        status: 'blocked',
        message: 'Media devices require HTTPS on LAN addresses.',
      };
    }

    const videoConstraint = this.#buildVideoConstraint();
    const audioConstraint = this.#buildAudioConstraint();

    try {
      this.cameraStream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: audioConstraint,
      });
      this.#applyTrackStates();
      return { status: 'ok', message: 'Camera and microphone ready.' };
    } catch {
      // Fallback: try audio-only if camera is absent or busy
      try {
        this.cameraStream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: audioConstraint,
        });
        this.videoEnabled = false;
        this.#applyTrackStates();
        return {
          status: 'audio-only',
          message: 'No camera detected or permission denied — joined with microphone only.',
        };
      } catch {
        this.cameraStream = new MediaStream();
        this.audioEnabled = false;
        this.videoEnabled = false;
        return {
          status: 'unavailable',
          message: 'Camera and microphone unavailable — joined in listen-only mode.',
        };
      }
    }
  }

  /**
   * Enumerate available videoinput and audioinput devices.
   */
  async getDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return { cameras: [], mics: [] };
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      cameras: devices.filter((d) => d.kind === 'videoinput'),
      mics: devices.filter((d) => d.kind === 'audioinput'),
    };
  }

  /**
   * Switch active camera, microphone, or video quality preset.
   * @param {{ cameraId?: string, micId?: string, quality?: 'sd'|'hd'|'fhd' }} opts
   */
  async updateDevices({ cameraId, micId, quality }) {
    if (cameraId !== undefined) this.selectedCameraId = cameraId;
    if (micId !== undefined) this.selectedMicId = micId;
    if (quality && QUALITY_PRESETS[quality]) this.quality = quality;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return null;
    }

    const oldStream = this.cameraStream;
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: this.#buildVideoConstraint(),
        audio: this.#buildAudioConstraint(),
      });
      this.cameraStream = nextStream;
      this.#applyTrackStates();

      if (oldStream) {
        for (const track of oldStream.getTracks()) {
          track.stop();
        }
      }
      return nextStream;
    } catch {
      return null;
    }
  }

  /**
   * Return the stream currently rendered on the local preview/tile.
   */
  getActiveVideoStream() {
    if (this.screenSharing && this.screenStream) {
      return this.screenStream;
    }
    return this.cameraStream;
  }

  getAudioTrack() {
    return this.cameraStream?.getAudioTracks()[0] || null;
  }

  getVideoTrack() {
    if (this.screenSharing && this.screenStream) {
      return this.screenStream.getVideoTracks()[0] || null;
    }
    return this.cameraStream?.getVideoTracks()[0] || null;
  }

  toggleAudio() {
    const track = this.getAudioTrack();
    if (!track) {
      this.audioEnabled = false;
      return false;
    }
    this.audioEnabled = !this.audioEnabled;
    track.enabled = this.audioEnabled;
    return this.audioEnabled;
  }

  toggleVideo() {
    const track = this.cameraStream?.getVideoTracks()[0];
    if (!track) {
      this.videoEnabled = false;
      return false;
    }
    this.videoEnabled = !this.videoEnabled;
    track.enabled = this.videoEnabled;
    return this.videoEnabled;
  }

  /**
   * Start screen capture via getDisplayMedia.
   * @param {() => void} onEnded
   */
  async startScreenShare(onEnded) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Screen sharing is not supported in this browser.');
    }

    this.screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 60 } },
      audio: false,
    });
    this.screenSharing = true;

    const screenTrack = this.screenStream.getVideoTracks()[0];
    if (screenTrack) {
      screenTrack.addEventListener('ended', () => {
        if (this.screenSharing) {
          this.stopScreenShare();
          onEnded?.();
        }
      });
    }

    return screenTrack;
  }

  stopScreenShare() {
    this.screenSharing = false;
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) {
        track.stop();
      }
      this.screenStream = null;
    }
    return this.cameraStream?.getVideoTracks()[0] || null;
  }

  /**
   * Monitor audio RMS level (0..100) for a given MediaStream.
   * @param {string} id
   * @param {MediaStream} stream
   * @param {(level: number, isSpeaking: boolean) => void} callback
   */
  startAudioMonitor(id, stream, callback) {
    this.stopAudioMonitor(id);
    if (!stream || stream.getAudioTracks().length === 0) return;

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    if (!this.audioCtx) {
      this.audioCtx = new AudioContextClass();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }

    const source = this.audioCtx.createMediaStreamSource(stream);
    const analyser = this.audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);
    const timer = setInterval(() => {
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        sum += data[i];
      }
      const avg = sum / data.length;
      const level = Math.min(100, Math.round((avg / 96) * 100));
      callback(level, level > 14);
    }, 100);

    this.monitors.set(id, { timer, source, analyser });
  }

  stopAudioMonitor(id) {
    const entry = this.monitors.get(id);
    if (!entry) return;
    clearInterval(entry.timer);
    try {
      entry.source.disconnect();
      entry.analyser.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
    this.monitors.delete(id);
  }

  dispose() {
    for (const id of Array.from(this.monitors.keys())) {
      this.stopAudioMonitor(id);
    }
    this.stopScreenShare();
    if (this.cameraStream) {
      for (const track of this.cameraStream.getTracks()) {
        track.stop();
      }
      this.cameraStream = null;
    }
  }

  #buildVideoConstraint() {
    const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.hd;
    if (this.selectedCameraId) {
      return { ...preset, deviceId: { exact: this.selectedCameraId } };
    }
    return preset;
  }

  #buildAudioConstraint() {
    const base = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    if (this.selectedMicId) {
      return { ...base, deviceId: { exact: this.selectedMicId } };
    }
    return base;
  }

  #applyTrackStates() {
    const audioTrack = this.cameraStream?.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = this.audioEnabled;
    } else {
      this.audioEnabled = false;
    }

    const videoTrack = this.cameraStream?.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = this.videoEnabled;
    } else {
      this.videoEnabled = false;
    }
  }
}
