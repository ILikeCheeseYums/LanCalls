/**
 * WebRTC peer mesh manager implementing Perfect Negotiation.
 * Supports pure-LAN host candidates (`iceServers: []`) and WAN STUN/TURN servers.
 */
export class PeerMeshManager {
  /**
   * @param {object} options
   * @param {string} options.localPeerId
   * @param {() => Array<RTCIceServer>} [options.getIceServers]
   * @param {() => { audioTrack: MediaStreamTrack|null, videoTrack: MediaStreamTrack|null, stream: MediaStream|null }} options.getLocalMedia
   * @param {(targetPeerId: string, data: object) => void} options.sendSignal
   * @param {(peerId: string, stream: MediaStream) => void} options.onRemoteStream
   * @param {(peerId: string, state: string) => void} options.onPeerConnectionState
   * @param {(peerId: string, statsText: string) => void} options.onPeerStats
   */
  constructor({
    localPeerId,
    getIceServers = () => [],
    getLocalMedia,
    sendSignal,
    onRemoteStream,
    onPeerConnectionState,
    onPeerStats,
  }) {
    this.localPeerId = localPeerId;
    this.getIceServers = getIceServers;
    this.getLocalMedia = getLocalMedia;
    this.sendSignal = sendSignal;
    this.onRemoteStream = onRemoteStream;
    this.onPeerConnectionState = onPeerConnectionState;
    this.onPeerStats = onPeerStats;

    /** @type {Map<string, object>} */
    this.peers = new Map();

    this.statsInterval = setInterval(() => this.#pollStats(), 3000);
  }

  /**
   * Create a peer connection and optionally initiate offer if impolite/initiator.
   * @param {string} remotePeerId
   * @param {boolean} shouldInitiate
   */
  connectPeer(remotePeerId, shouldInitiate = false) {
    if (this.peers.has(remotePeerId) || remotePeerId === this.localPeerId) return;

    const pc = new RTCPeerConnection({
      iceServers: this.getIceServers(),
    });

    const remoteStream = new MediaStream();
    const polite = this.localPeerId < remotePeerId;

    const state = {
      pc,
      remoteStream,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      audioSender: null,
      videoSender: null,
      audioTransceiver: null,
      videoTransceiver: null,
    };

    this.peers.set(remotePeerId, state);

    const { audioTrack, videoTrack, stream } = this.getLocalMedia();
    if (audioTrack && stream) {
      state.audioSender = pc.addTrack(audioTrack, stream);
    } else {
      state.audioTransceiver = pc.addTransceiver('audio', { direction: 'recvonly' });
      state.audioSender = state.audioTransceiver.sender;
    }

    if (videoTrack && stream) {
      state.videoSender = pc.addTrack(videoTrack, stream);
    } else {
      state.videoTransceiver = pc.addTransceiver('video', { direction: 'recvonly' });
      state.videoSender = state.videoTransceiver.sender;
    }

    pc.ontrack = (event) => {
      const targetStream = event.streams[0] || remoteStream;
      if (!event.streams[0]) {
        remoteStream.addTrack(event.track);
      }
      this.onRemoteStream(remotePeerId, targetStream);
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.sendSignal(remotePeerId, { type: 'candidate', candidate });
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        state.makingOffer = true;
        await pc.setLocalDescription();
        this.sendSignal(remotePeerId, {
          type: 'description',
          description: pc.localDescription,
        });
      } catch (err) {
        console.error('Negotiation error:', err);
      } finally {
        state.makingOffer = false;
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      this.onPeerConnectionState(remotePeerId, iceState);
      if (iceState === 'failed') {
        pc.restartIce();
      }
    };

    pc.onconnectionstatechange = () => {
      this.onPeerConnectionState(remotePeerId, pc.connectionState);
    };
  }

  /**
   * Handle an incoming WebRTC signaling payload (SDP description or ICE candidate).
   * @param {string} fromPeerId
   * @param {object} data
   */
  async handleSignal(fromPeerId, data) {
    if (!this.peers.has(fromPeerId)) {
      this.connectPeer(fromPeerId, false);
    }
    const state = this.peers.get(fromPeerId);
    if (!state) return;

    const { pc } = state;

    try {
      if (data.type === 'description') {
        const description = data.description;
        const readyForOffer =
          !state.makingOffer &&
          (pc.signalingState === 'stable' || state.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;

        state.ignoreOffer = !state.polite && offerCollision;
        if (state.ignoreOffer) return;

        state.isSettingRemoteAnswerPending = description.type === 'answer';
        await pc.setRemoteDescription(description);
        state.isSettingRemoteAnswerPending = false;

        // Flush buffered ICE candidates now that remote description is set
        while (state.pendingCandidates.length > 0) {
          const cand = state.pendingCandidates.shift();
          await pc.addIceCandidate(cand);
        }

        if (description.type === 'offer') {
          await pc.setLocalDescription();
          this.sendSignal(fromPeerId, {
            type: 'description',
            description: pc.localDescription,
          });
        }
      } else if (data.type === 'candidate' && data.candidate) {
        if (pc.remoteDescription) {
          try {
            await pc.addIceCandidate(data.candidate);
          } catch (err) {
            if (!state.ignoreOffer) throw err;
          }
        } else {
          state.pendingCandidates.push(data.candidate);
        }
      }
    } catch (err) {
      console.error(`Signaling failure with peer ${fromPeerId}:`, err);
    }
  }

  /**
   * Replace an outgoing track (e.g. camera <-> screen share or device switch) without renegotiating.
   * @param {'audio'|'video'} kind
   * @param {MediaStreamTrack|null} newTrack
   * @param {MediaStream|null} stream
   */
  async replaceTrack(kind, newTrack, stream) {
    for (const state of this.peers.values()) {
      const sender = kind === 'audio' ? state.audioSender : state.videoSender;
      const transceiver = kind === 'audio' ? state.audioTransceiver : state.videoTransceiver;
      if (sender) {
        if (transceiver && newTrack && transceiver.direction === 'recvonly') {
          transceiver.direction = 'sendrecv';
        }
        await sender.replaceTrack(newTrack);
      } else if (newTrack && stream) {
        const added = state.pc.addTrack(newTrack, stream);
        if (kind === 'audio') state.audioSender = added;
        else state.videoSender = added;
      }
    }
  }

  removePeer(remotePeerId) {
    const state = this.peers.get(remotePeerId);
    if (!state) return;
    state.pc.onnegotiationneeded = null;
    state.pc.onicecandidate = null;
    state.pc.ontrack = null;
    state.pc.close();
    this.peers.delete(remotePeerId);
  }

  closeAll() {
    clearInterval(this.statsInterval);
    for (const peerId of Array.from(this.peers.keys())) {
      this.removePeer(peerId);
    }
  }

  async #pollStats() {
    for (const [peerId, state] of this.peers.entries()) {
      if (state.pc.connectionState !== 'connected') continue;
      try {
        const report = await state.pc.getStats();
        let activePair = null;
        let localCand = null;

        for (const stat of report.values()) {
          if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) {
            activePair = stat;
            break;
          }
        }
        if (activePair && activePair.localCandidateId) {
          localCand = report.get(activePair.localCandidateId);
        }

        if (activePair) {
          const rttMs =
            typeof activePair.currentRoundTripTime === 'number'
              ? `${Math.round(activePair.currentRoundTripTime * 1000)}ms`
              : '';
          const candType = localCand?.candidateType;
          const route =
            candType === 'host'
              ? 'LAN Direct'
              : candType === 'relay'
                ? 'TURN Relay'
                : candType === 'srflx' || candType === 'prflx'
                  ? 'NAT Direct'
                  : candType || 'P2P';
          this.onPeerStats(peerId, rttMs ? `${route} · ${rttMs}` : route);
        }
      } catch {
        // Ignore transient stats errors on closing connections
      }
    }
  }
}
