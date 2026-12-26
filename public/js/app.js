import { MediaController } from './media.js';
import { CallUI, installOverlayFallbacks } from './ui.js';
import { PeerMeshManager } from './webrtc.js';

const ROOM_WORDS = [
  'amber', 'breeze', 'cedar', 'delta', 'echo', 'fjord', 'grove', 'harbor',
  'indigo', 'jasper', 'kestrel', 'lagoon', 'meadow', 'nova', 'olive', 'summit',
];

function randomRoomCode() {
  const a = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
  const b = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
  const num = Math.floor(10 + Math.random() * 90);
  return `${a}-${b}-${num}`;
}

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const DEFAULT_STUN_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) {
    return true;
  }
  return (
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  );
}

class LanCallsApp {
  constructor() {
    this.media = new MediaController();
    this.ui = new CallUI();
    this.ws = null;
    this.localPeerId = null;
    this.inCall = false;
    this.currentRoomId = null;
    this.handRaised = false;
    this.unreadChatCount = 0;
    this.callStartTime = null;
    this.callTimerInterval = null;
    this.reconnectDelay = 1000;
    this.serverInfo = null;
    this.wanEnabled = !isPrivateOrLocalHost(window.location.hostname);

    /** @type {Map<string, { peerId: string, displayName: string, mediaState: object }>} */
    this.remotePeers = new Map();
    this.peerMesh = null;

    this.#cacheElements();
    this.#bindEvents();
  }

  #cacheElements() {
    this.connectionBadge = document.getElementById('connection-badge');
    this.secureWarning = document.getElementById('secure-warning');
    this.lobbyView = document.getElementById('lobby-view');
    this.callView = document.getElementById('call-view');
    this.headerRoomPill = document.getElementById('header-room-pill');
    this.headerRoomName = document.getElementById('header-room-name');
    this.callTimer = document.getElementById('call-timer');

    this.previewVideo = document.getElementById('preview-video');
    this.previewPlaceholder = document.getElementById('preview-placeholder');
    this.previewStatusText = document.getElementById('preview-status-text');
    this.lobbyMicBtn = document.getElementById('lobby-mic-btn');
    this.lobbyCamBtn = document.getElementById('lobby-cam-btn');
    this.lobbyMicMeter = document.getElementById('lobby-mic-meter');
    this.lobbyMicMeterFill = document.getElementById('lobby-mic-meter-fill');

    this.joinForm = document.getElementById('join-form');
    this.displayNameInput = document.getElementById('display-name');
    this.displayNameError = document.getElementById('display-name-error');
    this.roomIdInput = document.getElementById('room-id');
    this.roomIdError = document.getElementById('room-id-error');
    this.roomListedCheckbox = document.getElementById('room-listed');
    this.generateRoomBtn = document.getElementById('generate-room-btn');

    this.callMicBtn = document.getElementById('call-mic-btn');
    this.callCamBtn = document.getElementById('call-cam-btn');
    this.callScreenBtn = document.getElementById('call-screen-btn');
    this.callHandBtn = document.getElementById('call-hand-btn');
    this.callChatBtn = document.getElementById('call-chat-btn');
    this.chatUnreadDot = document.getElementById('chat-unread-dot');
    this.callLeaveBtn = document.getElementById('call-leave-btn');

    this.sidePanel = document.getElementById('side-panel');
    this.closeSidePanelBtn = document.getElementById('close-side-panel-btn');
    this.chatForm = document.getElementById('chat-form');
    this.chatInput = document.getElementById('chat-input');

    this.inviteDialog = document.getElementById('invite-dialog');
    this.openInviteBtn = document.getElementById('open-invite-btn');
    this.lanUrlList = document.getElementById('lan-url-list');
    this.configuredPublicUrlWrap = document.getElementById('configured-public-url-wrap');
    this.publicUrlList = document.getElementById('public-url-list');
    this.customPublicUrlWrap = document.getElementById('custom-public-url-wrap');
    this.customPublicUrlInput = document.getElementById('custom-public-url');
    this.copyPublicUrlBtn = document.getElementById('copy-public-url-btn');

    this.settingsDialog = document.getElementById('settings-dialog');
    this.openSettingsBtn = document.getElementById('open-settings-btn');
    this.cameraSelect = document.getElementById('camera-select');
    this.micSelect = document.getElementById('mic-select');
    this.qualitySelect = document.getElementById('quality-select');
    this.wanModeCheckbox = document.getElementById('wan-mode-checkbox');
  }

  async init() {
    installOverlayFallbacks();

    if (!window.isSecureContext) {
      this.secureWarning.hidden = false;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      this.callScreenBtn.hidden = true;
    }

    const savedName = localStorage.getItem('lancalls_name');
    if (savedName) {
      this.displayNameInput.value = savedName;
    }

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    this.roomIdInput.value = urlRoom ? urlRoom : randomRoomCode();

    const savedPublicUrl = localStorage.getItem('lancalls_public_url');
    if (savedPublicUrl) {
      this.customPublicUrlInput.value = savedPublicUrl;
    }

    const savedWanPref = localStorage.getItem('lancalls_wan_mode');
    if (savedWanPref === '1') {
      this.wanEnabled = true;
    }

    await this.#fetchServerInfo();
    this.wanModeCheckbox.checked = this.wanEnabled;

    const mediaResult = await this.media.initLocalMedia();
    if (mediaResult.status !== 'ok') {
      this.previewStatusText.textContent = mediaResult.message;
      this.ui.announce(mediaResult.message);
    }

    this.#syncLobbyPreview();
    await this.#populateDeviceSelectors();
    this.#connectWebSocket();
  }

  #bindEvents() {
    this.generateRoomBtn.addEventListener('click', () => {
      this.roomIdInput.value = randomRoomCode();
      this.#clearFieldError(this.roomIdInput, this.roomIdError);
    });

    // Validation on blur / clear on input (Modern Web Guidance forms guide)
    this.displayNameInput.addEventListener('blur', () => this.#validateName(false));
    this.displayNameInput.addEventListener('input', () => {
      if (this.displayNameInput.value.trim()) {
        this.#clearFieldError(this.displayNameInput, this.displayNameError);
      }
    });

    this.roomIdInput.addEventListener('blur', () => this.#validateRoom(false));
    this.roomIdInput.addEventListener('input', () => {
      if (this.roomIdInput.value.trim()) {
        this.#clearFieldError(this.roomIdInput, this.roomIdError);
      }
    });

    this.joinForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameValid = this.#validateName(true);
      const roomValid = this.#validateRoom(true);
      if (!nameValid) {
        this.displayNameInput.focus();
        return;
      }
      if (!roomValid) {
        this.roomIdInput.focus();
        return;
      }
      this.#joinRoom(this.roomIdInput.value.trim());
    });

    this.lobbyMicBtn.addEventListener('click', () => this.#toggleMic());
    this.lobbyCamBtn.addEventListener('click', () => this.#toggleCam());
    this.callMicBtn.addEventListener('click', () => this.#toggleMic());
    this.callCamBtn.addEventListener('click', () => this.#toggleCam());
    this.callScreenBtn.addEventListener('click', () => this.#toggleScreenShare());
    this.callHandBtn.addEventListener('click', () => this.#toggleHand());
    this.callLeaveBtn.addEventListener('click', () => this.#leaveCall());

    this.callChatBtn.addEventListener('click', () => this.#toggleSidePanel());
    this.closeSidePanelBtn.addEventListener('click', () => this.#toggleSidePanel(false));

    this.chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.chatInput.value.trim();
      if (!text || !this.inCall) return;
      this.#sendWS({ type: 'chat-message', text });
      this.chatInput.value = '';
    });

    document.getElementById('reaction-popover').addEventListener('click', (e) => {
      const btn = e.target.closest('.reaction-choice');
      if (!btn || !this.inCall) return;
      const emoji = btn.dataset.emoji;
      this.#sendWS({ type: 'reaction', emoji });
      const popover = document.getElementById('reaction-popover');
      if (typeof popover.hidePopover === 'function') {
        popover.hidePopover();
      } else {
        popover.hidden = true;
      }
    });

    this.openInviteBtn.addEventListener('click', async () => {
      await this.#refreshInviteDialog();
      this.inviteDialog.showModal();
    });

    this.openSettingsBtn.addEventListener('click', async () => {
      await this.#populateDeviceSelectors();
      this.settingsDialog.showModal();
    });

    this.settingsDialog.addEventListener('close', async () => {
      const nextCam = this.cameraSelect.value;
      const nextMic = this.micSelect.value;
      const nextQuality = this.qualitySelect.value;
      const changed =
        nextCam !== this.media.selectedCameraId ||
        nextMic !== this.media.selectedMicId ||
        nextQuality !== this.media.quality;

      if (changed) {
        const newStream = await this.media.updateDevices({
          cameraId: nextCam,
          micId: nextMic,
          quality: nextQuality,
        });
        if (newStream) {
          this.#syncLobbyPreview();
          if (this.inCall && this.peerMesh) {
            await this.peerMesh.replaceTrack('audio', this.media.getAudioTrack(), newStream);
            if (!this.media.screenSharing) {
              await this.peerMesh.replaceTrack('video', this.media.getVideoTrack(), newStream);
              this.#updateLocalTile();
            }
          }
        }
      }
      this.settingsDialog.returnValue = '';
    });

    this.inviteDialog.addEventListener('close', () => {
      this.inviteDialog.returnValue = '';
    });

    this.customPublicUrlInput.addEventListener('input', () => {
      localStorage.setItem('lancalls_public_url', this.customPublicUrlInput.value.trim());
    });

    this.copyPublicUrlBtn.addEventListener('click', async () => {
      const raw = this.customPublicUrlInput.value.trim().replace(/\/+$/, '');
      if (!raw) {
        this.customPublicUrlInput.focus();
        return;
      }
      let shareUrl = raw;
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          this.customPublicUrlInput.focus();
          return;
        }
        if (this.currentRoomId) {
          parsed.searchParams.set('room', this.currentRoomId);
        }
        shareUrl = parsed.toString();
      } catch {
        this.customPublicUrlInput.focus();
        return;
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        this.copyPublicUrlBtn.textContent = 'Copied!';
        setTimeout(() => {
          this.copyPublicUrlBtn.textContent = 'Copy';
        }, 1500);
      } catch {
        this.copyPublicUrlBtn.textContent = 'Copy failed';
      }
    });

    this.wanModeCheckbox.addEventListener('change', () => {
      this.wanEnabled = this.wanModeCheckbox.checked;
      localStorage.setItem('lancalls_wan_mode', this.wanEnabled ? '1' : '0');
    });

    document.addEventListener('keydown', (e) => {
      if (!this.inCall || e.isComposing) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'm') {
        this.#toggleMic();
      } else if (key === 'v') {
        this.#toggleCam();
      } else if (key === 'c') {
        this.#toggleSidePanel();
      }
    });
  }

  #validateName(touched) {
    const val = this.displayNameInput.value.trim();
    if (!val && (touched || this.displayNameInput.dataset.dirty)) {
      this.#setFieldError(this.displayNameInput, this.displayNameError, 'Enter your display name.');
      return false;
    }
    this.displayNameInput.dataset.dirty = '1';
    this.#clearFieldError(this.displayNameInput, this.displayNameError);
    return Boolean(val);
  }

  #validateRoom(touched) {
    const val = this.roomIdInput.value.trim();
    if (!val && (touched || this.roomIdInput.dataset.dirty)) {
      this.#setFieldError(this.roomIdInput, this.roomIdError, 'Enter a room name or code.');
      return false;
    }
    this.roomIdInput.dataset.dirty = '1';
    this.#clearFieldError(this.roomIdInput, this.roomIdError);
    return Boolean(val);
  }

  #setFieldError(input, errEl, msg) {
    input.setAttribute('aria-invalid', 'true');
    errEl.textContent = msg;
  }

  #clearFieldError(input, errEl) {
    input.removeAttribute('aria-invalid');
    errEl.textContent = '';
  }

  #connectWebSocket() {
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}/ws`;

    this.connectionBadge.dataset.state = 'connecting';
    this.connectionBadge.textContent = 'Connecting…';

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectDelay = 1000;
      this.connectionBadge.dataset.state = 'connected';
      this.connectionBadge.textContent = 'LAN Ready';
      if (!this.inCall) {
        this.#sendWS({ type: 'subscribe-lobby' });
      }
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      this.#handleSignalMessage(msg);
    });

    ws.addEventListener('close', () => {
      this.connectionBadge.dataset.state = 'disconnected';
      this.connectionBadge.textContent = 'Reconnecting…';
      setTimeout(() => this.#connectWebSocket(), this.reconnectDelay);
      this.reconnectDelay = Math.min(8000, this.reconnectDelay * 1.5);
    });
  }

  #sendWS(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  #handleSignalMessage(msg) {
    switch (msg.type) {
      case 'welcome':
        this.localPeerId = msg.peerId;
        break;

      case 'lobby-rooms':
        if (!this.inCall) {
          this.ui.renderLobbyRooms(msg.rooms || [], (roomId) => {
            this.roomIdInput.value = roomId;
            if (!this.displayNameInput.value.trim()) {
              this.displayNameInput.value = `Guest-${(this.localPeerId || 'lan').slice(0, 4)}`;
            }
            this.#joinRoom(roomId);
          });
        }
        break;

      case 'room-joined':
        this.#enterCallView(msg);
        break;

      case 'peer-joined': {
        const peer = msg.peer;
        this.remotePeers.set(peer.peerId, peer);
        this.ui.upsertVideoTile({
          peerId: peer.peerId,
          displayName: peer.displayName,
          mediaState: peer.mediaState,
        });
        this.#refreshParticipantsList();
        this.ui.appendChatMessage({
          isSystem: true,
          text: `${peer.displayName} joined the room.`,
          timestamp: Date.now(),
        });
        this.ui.announce(`${peer.displayName} joined the call.`);
        // Existing peers wait for the newly joined peer to initiate offers
        this.peerMesh?.connectPeer(peer.peerId, false);
        break;
      }

      case 'peer-left': {
        const existing = this.remotePeers.get(msg.peerId);
        this.remotePeers.delete(msg.peerId);
        this.media.stopAudioMonitor(`peer-${msg.peerId}`);
        this.peerMesh?.removePeer(msg.peerId);
        this.ui.removeVideoTile(msg.peerId);
        this.#refreshParticipantsList();
        if (existing) {
          this.ui.appendChatMessage({
            isSystem: true,
            text: `${existing.displayName} left the room.`,
            timestamp: Date.now(),
          });
          this.ui.announce(`${existing.displayName} left the call.`);
        }
        break;
      }

      case 'peer-media-state': {
        const peer = this.remotePeers.get(msg.peerId);
        if (peer) {
          peer.mediaState = msg.mediaState;
          this.ui.upsertVideoTile({
            peerId: peer.peerId,
            displayName: peer.displayName,
            mediaState: peer.mediaState,
          });
          this.#refreshParticipantsList();
        }
        break;
      }

      case 'signal':
        this.peerMesh?.handleSignal(msg.fromPeerId, msg.data);
        break;

      case 'chat-message':
        this.ui.appendChatMessage(msg);
        if (this.sidePanel.hidden) {
          this.unreadChatCount += 1;
          this.chatUnreadDot.hidden = false;
        }
        break;

      case 'reaction':
        this.ui.spawnReaction(msg);
        break;

      case 'error':
        this.ui.announce(msg.message || 'Signaling error', true);
        break;
    }
  }

  #joinRoom(roomId) {
    const displayName = this.displayNameInput.value.trim();
    localStorage.setItem('lancalls_name', displayName);

    this.#sendWS({
      type: 'join-room',
      roomId,
      displayName,
      listed: this.roomListedCheckbox.checked,
      mediaState: this.#currentMediaState(),
    });
  }

  #enterCallView(msg) {
    this.inCall = true;
    this.currentRoomId = msg.roomId;
    this.localPeerId = msg.peerId;
    this.remotePeers.clear();

    const url = new URL(window.location.href);
    url.searchParams.set('room', msg.roomId);
    window.history.replaceState({}, '', url);

    this.media.stopAudioMonitor('lobby');
    this.previewVideo.srcObject = null;

    this.lobbyView.hidden = true;
    this.callView.hidden = false;
    this.headerRoomPill.hidden = false;
    this.headerRoomName.textContent = msg.roomId;
    document.title = `${msg.roomId} | LanCalls`;

    this.#startCallTimer();

    this.peerMesh = new PeerMeshManager({
      localPeerId: this.localPeerId,
      getIceServers: () => this.#getActiveIceServers(),
      getLocalMedia: () => ({
        audioTrack: this.media.getAudioTrack(),
        videoTrack: this.media.getVideoTrack(),
        stream: this.media.getActiveVideoStream() || this.media.cameraStream,
      }),
      sendSignal: (targetPeerId, data) => {
        this.#sendWS({ type: 'signal', targetPeerId, data });
      },
      onRemoteStream: (peerId, stream) => {
        const peer = this.remotePeers.get(peerId);
        if (!peer) return;
        this.ui.upsertVideoTile({
          peerId,
          displayName: peer.displayName,
          stream,
          mediaState: peer.mediaState,
        });
        this.media.startAudioMonitor(`peer-${peerId}`, stream, (_lvl, speaking) => {
          this.ui.setTileSpeaking(peerId, speaking);
        });
      },
      onPeerConnectionState: (peerId, connState) => {
        if (connState === 'connected') {
          this.ui.setTileStats(peerId, 'LAN P2P');
        } else if (connState === 'connecting' || connState === 'checking') {
          this.ui.setTileStats(peerId, 'Connecting…');
        } else if (connState === 'disconnected' || connState === 'failed') {
          this.ui.setTileStats(peerId, 'Reconnecting…');
        }
      },
      onPeerStats: (peerId, text) => {
        this.ui.setTileStats(peerId, text);
      },
    });

    this.#updateLocalTile();
    if (this.media.cameraStream) {
      this.media.startAudioMonitor('local-call', this.media.cameraStream, (_lvl, speaking) => {
        this.ui.setTileSpeaking(this.localPeerId, speaking && this.media.audioEnabled);
      });
    }

    for (const peer of msg.peers || []) {
      this.remotePeers.set(peer.peerId, peer);
      this.ui.upsertVideoTile({
        peerId: peer.peerId,
        displayName: peer.displayName,
        mediaState: peer.mediaState,
      });
      this.peerMesh.connectPeer(peer.peerId, true);
    }

    this.#refreshParticipantsList();
    this.#syncControlButtons();
    this.ui.announce(`Joined room ${msg.roomId}`);
  }

  #leaveCall() {
    if (!this.inCall) return;
    this.#sendWS({ type: 'leave-room' });

    if (this.media.screenSharing) {
      this.media.stopScreenShare();
    }
    this.handRaised = false;
    this.inCall = false;
    this.currentRoomId = null;

    this.media.stopAudioMonitor('local-call');
    for (const peerId of this.remotePeers.keys()) {
      this.media.stopAudioMonitor(`peer-${peerId}`);
    }
    this.remotePeers.clear();

    this.peerMesh?.closeAll();
    this.peerMesh = null;
    this.ui.clearCallUI();

    clearInterval(this.callTimerInterval);
    this.callTimerInterval = null;
    this.callTimer.textContent = '00:00';

    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url);

    this.callView.hidden = true;
    this.headerRoomPill.hidden = true;
    this.sidePanel.hidden = true;
    this.callChatBtn.setAttribute('aria-expanded', 'false');
    this.lobbyView.hidden = false;
    document.title = 'LanCalls — Local Network Video Calls';

    this.#syncLobbyPreview();
    this.#sendWS({ type: 'subscribe-lobby' });
    this.ui.announce('Left the call.');
  }

  #toggleMic() {
    const enabled = this.media.toggleAudio();
    this.#syncControlButtons();
    if (this.inCall) {
      this.#updateLocalTile();
      this.#refreshParticipantsList();
      this.#sendMediaState();
    }
    this.ui.announce(enabled ? 'Microphone unmuted' : 'Microphone muted');
  }

  #toggleCam() {
    const enabled = this.media.toggleVideo();
    this.#syncControlButtons();
    if (this.inCall) {
      this.#updateLocalTile();
      this.#sendMediaState();
    } else {
      this.#syncLobbyPreview();
    }
    this.ui.announce(enabled ? 'Camera turned on' : 'Camera turned off');
  }

  async #toggleScreenShare() {
    if (!this.inCall || !this.peerMesh) return;

    if (this.media.screenSharing) {
      const camTrack = this.media.stopScreenShare();
      await this.peerMesh.replaceTrack('video', camTrack, this.media.cameraStream);
      this.#updateLocalTile();
      this.#syncControlButtons();
      this.#refreshParticipantsList();
      this.#sendMediaState();
      this.ui.announce('Stopped screen sharing');
      return;
    }

    try {
      const screenTrack = await this.media.startScreenShare(async () => {
        const camTrack = this.media.cameraStream?.getVideoTracks()[0] || null;
        await this.peerMesh?.replaceTrack('video', camTrack, this.media.cameraStream);
        this.#updateLocalTile();
        this.#syncControlButtons();
        this.#refreshParticipantsList();
        this.#sendMediaState();
      });

      await this.peerMesh.replaceTrack('video', screenTrack, this.media.screenStream);
      this.#updateLocalTile();
      this.#syncControlButtons();
      this.#refreshParticipantsList();
      this.#sendMediaState();
      this.ui.announce('Started screen sharing');
    } catch {
      // User cancelled screen picker
    }
  }

  #toggleHand() {
    if (!this.inCall) return;
    this.handRaised = !this.handRaised;
    this.#syncControlButtons();
    this.#updateLocalTile();
    this.#refreshParticipantsList();
    this.#sendMediaState();
    this.ui.announce(this.handRaised ? 'Hand raised' : 'Hand lowered');
  }

  #toggleSidePanel(forceState) {
    const willOpen = forceState !== undefined ? forceState : this.sidePanel.hidden;
    this.sidePanel.hidden = !willOpen;
    this.callChatBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      this.unreadChatCount = 0;
      this.chatUnreadDot.hidden = true;
      this.chatInput.focus();
    }
  }

  #syncLobbyPreview() {
    const hasVideo = Boolean(this.media.cameraStream?.getVideoTracks()[0]) && this.media.videoEnabled;
    this.previewVideo.srcObject = hasVideo ? this.media.cameraStream : null;
    this.previewVideo.hidden = !hasVideo;
    this.previewPlaceholder.hidden = hasVideo;

    if (!hasVideo && this.media.cameraStream?.getVideoTracks()[0]) {
      this.previewStatusText.textContent = 'Camera is off';
    }

    if (this.media.cameraStream && !this.inCall) {
      this.media.startAudioMonitor('lobby', this.media.cameraStream, (level) => {
        const displayLevel = this.media.audioEnabled ? level : 0;
        this.lobbyMicMeterFill.style.inlineSize = `${displayLevel}%`;
        this.lobbyMicMeter.setAttribute('aria-valuenow', String(displayLevel));
      });
    }
    this.#syncControlButtons();
  }

  #syncControlButtons() {
    const micOn = this.media.audioEnabled;
    const camOn = this.media.videoEnabled;

    this.lobbyMicBtn.setAttribute('aria-pressed', String(micOn));
    document.getElementById('lobby-mic-label').textContent = micOn ? 'Mic On' : 'Mic Muted';

    this.lobbyCamBtn.setAttribute('aria-pressed', String(camOn));
    document.getElementById('lobby-cam-label').textContent = camOn ? 'Cam On' : 'Cam Off';

    this.callMicBtn.setAttribute('aria-pressed', String(micOn));
    this.callCamBtn.setAttribute('aria-pressed', String(camOn));
    this.callScreenBtn.setAttribute('aria-pressed', String(this.media.screenSharing));
    this.callHandBtn.setAttribute('aria-pressed', String(this.handRaised));
  }

  #currentMediaState() {
    return {
      audioEnabled: this.media.audioEnabled,
      videoEnabled: this.media.videoEnabled,
      screenSharing: this.media.screenSharing,
      handRaised: this.handRaised,
    };
  }

  #sendMediaState() {
    this.#sendWS({ type: 'media-state', mediaState: this.#currentMediaState() });
  }

  #updateLocalTile() {
    if (!this.localPeerId) return;
    const displayName = this.displayNameInput.value.trim() || 'You';
    this.ui.upsertVideoTile({
      peerId: this.localPeerId,
      displayName,
      isLocal: true,
      stream: this.media.getActiveVideoStream(),
      mediaState: this.#currentMediaState(),
    });
  }

  #refreshParticipantsList() {
    const list = [
      {
        peerId: this.localPeerId,
        displayName: this.displayNameInput.value.trim() || 'You',
        isLocal: true,
        mediaState: this.#currentMediaState(),
      },
      ...Array.from(this.remotePeers.values()),
    ];
    this.ui.renderParticipants(list);
  }

  #startCallTimer() {
    clearInterval(this.callTimerInterval);
    this.callStartTime = Date.now();
    this.callTimer.textContent = '00:00';
    this.callTimerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - this.callStartTime) / 1000);
      this.callTimer.textContent = formatDuration(elapsed);
    }, 1000);
  }

  async #populateDeviceSelectors() {
    const { cameras, mics } = await this.media.getDevices();

    this.cameraSelect.replaceChildren();
    if (cameras.length === 0) {
      this.cameraSelect.add(new Option('No camera found', ''));
    } else {
      for (const [idx, cam] of cameras.entries()) {
        this.cameraSelect.add(new Option(cam.label || `Camera ${idx + 1}`, cam.deviceId));
      }
      if (this.media.selectedCameraId) {
        this.cameraSelect.value = this.media.selectedCameraId;
      }
    }

    this.micSelect.replaceChildren();
    if (mics.length === 0) {
      this.micSelect.add(new Option('No microphone found', ''));
    } else {
      for (const [idx, mic] of mics.entries()) {
        this.micSelect.add(new Option(mic.label || `Microphone ${idx + 1}`, mic.deviceId));
      }
      if (this.media.selectedMicId) {
        this.micSelect.value = this.media.selectedMicId;
      }
    }
  }

  async #fetchServerInfo() {
    try {
      const res = await fetch('/api/info');
      if (!res.ok) return null;
      const info = await res.json();
      this.serverInfo = info;
      if (info.wanEnabled) {
        this.wanEnabled = true;
      }
      return info;
    } catch {
      return null;
    }
  }

  #getActiveIceServers() {
    if (!this.wanEnabled) {
      return [];
    }
    if (Array.isArray(this.serverInfo?.iceServers) && this.serverInfo.iceServers.length > 0) {
      return this.serverInfo.iceServers;
    }
    return DEFAULT_STUN_SERVERS;
  }

  async #refreshInviteDialog() {
    this.lanUrlList.replaceChildren();
    this.publicUrlList.replaceChildren();
    try {
      const info = await this.#fetchServerInfo();
      if (!info) throw new Error('Unavailable');
      const suffix = this.currentRoomId ? `/?room=${encodeURIComponent(this.currentRoomId)}` : '';

      if (info.publicUrl) {
        this.configuredPublicUrlWrap.hidden = false;
        this.customPublicUrlWrap.hidden = true;
        this.publicUrlList.appendChild(this.#buildCopyUrlItem(`${info.publicUrl}${suffix}`));
      } else {
        this.configuredPublicUrlWrap.hidden = true;
        this.customPublicUrlWrap.hidden = false;
      }

      const entries =
        info.lanUrls && info.lanUrls.length > 0
          ? info.lanUrls.map((item) => ({ url: `${item.url}${suffix}` }))
          : [{ url: `${info.localUrl}${suffix}` }];

      for (const entry of entries) {
        this.lanUrlList.appendChild(this.#buildCopyUrlItem(entry.url));
      }
    } catch {
      const li = document.createElement('li');
      li.textContent = window.location.href;
      this.lanUrlList.appendChild(li);
    }
  }

  #buildCopyUrlItem(url) {
    const li = document.createElement('li');
    li.className = 'lan-url-item';

    const code = document.createElement('code');
    code.textContent = url;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-compact';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => {
          copyBtn.textContent = 'Copy';
        }, 1500);
      } catch {
        copyBtn.textContent = 'Copy failed';
      }
    });

    li.append(code, copyBtn);
    return li;
  }
}

const app = new LanCallsApp();
app.init();
