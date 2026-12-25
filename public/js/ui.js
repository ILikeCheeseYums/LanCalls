/**
 * Install progressive-enhancement fallbacks for <dialog closedby="any"> and [popover]
 * where native support is missing, per Modern Web Guidance.
 */
export function installOverlayFallbacks() {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e, dialog)) {
          dialog.close();
        }
      });
    }
  }

  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    const popover = document.getElementById('reaction-popover');
    const trigger = document.getElementById('call-react-btn');
    if (popover && trigger) {
      popover.hidden = true;
      trigger.addEventListener('click', () => {
        popover.hidden = !popover.hidden;
      });
      document.addEventListener('click', (e) => {
        if (!popover.hidden && !popover.contains(e.target) && !trigger.contains(e.target)) {
          popover.hidden = true;
        }
      });
    }
  }
}

function getInitials(name) {
  const parts = String(name || 'G').trim().split(/\s+/);
  return parts
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * UI renderer for lobby room list, video stage tiles, participants, chat, and announcements.
 */
export class CallUI {
  constructor() {
    this.videoStage = document.getElementById('video-stage');
    this.tiles = new Map();
    this.pinnedPeerId = null;
    this.pinnedStrip = null;

    this.livePolite = document.getElementById('live-polite');
    this.liveAssertive = document.getElementById('live-assertive');
    this.reactionLayer = document.getElementById('reaction-layer');
    this.chatMessages = document.getElementById('chat-messages');
    this.participantsList = document.getElementById('participants-list');
    this.participantCount = document.getElementById('participant-count');
  }

  announce(message, urgent = false) {
    const region = urgent ? this.liveAssertive : this.livePolite;
    if (!region) return;
    region.textContent = '';
    requestAnimationFrame(() => {
      region.textContent = message;
    });
  }

  renderLobbyRooms(rooms, onJoinRoom) {
    const list = document.getElementById('active-rooms-list');
    const emptyText = document.getElementById('no-rooms-text');
    const countPill = document.getElementById('active-rooms-count');

    countPill.textContent = `${rooms.length} active`;
    list.replaceChildren();

    if (rooms.length === 0) {
      list.hidden = true;
      emptyText.hidden = false;
      return;
    }

    emptyText.hidden = true;
    list.hidden = false;

    for (const room of rooms) {
      const li = document.createElement('li');
      li.className = 'room-list-item';

      const meta = document.createElement('div');
      meta.className = 'room-meta';

      const nameEl = document.createElement('span');
      nameEl.className = 'room-meta-name';
      nameEl.textContent = room.roomId;

      const peersEl = document.createElement('span');
      peersEl.className = 'room-meta-peers';
      const label = room.participantCount === 1 ? '1 person' : `${room.participantCount} people`;
      peersEl.textContent = `${label} · ${room.participants.join(', ')}`;

      meta.append(nameEl, peersEl);

      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'btn btn-primary btn-compact';
      joinBtn.textContent = 'Join';
      joinBtn.addEventListener('click', () => onJoinRoom(room.roomId));

      li.append(meta, joinBtn);
      list.appendChild(li);
    }
  }

  upsertVideoTile({ peerId, displayName, isLocal = false, stream = null, mediaState = {} }) {
    let record = this.tiles.get(peerId);

    if (!record) {
      const tile = document.createElement('div');
      tile.className = `video-tile${isLocal ? ' is-local' : ''}`;
      tile.dataset.peerId = peerId;

      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = isLocal;

      const avatar = document.createElement('div');
      avatar.className = 'tile-avatar';
      const circle = document.createElement('div');
      circle.className = 'avatar-circle';
      circle.textContent = getInitials(displayName);
      avatar.appendChild(circle);

      const topBar = document.createElement('div');
      topBar.className = 'tile-top-bar';

      const badges = document.createElement('div');
      badges.className = 'tile-badges';

      const handBadge = document.createElement('span');
      handBadge.className = 'tile-badge tile-badge-hand';
      handBadge.textContent = 'Hand raised';
      handBadge.hidden = true;

      const statsBadge = document.createElement('span');
      statsBadge.className = 'tile-badge';
      statsBadge.textContent = isLocal ? 'You' : 'Connecting…';

      badges.append(handBadge, statsBadge);

      const actions = document.createElement('div');
      actions.className = 'tile-actions';

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'tile-action-btn';
      pinBtn.setAttribute('aria-label', `Pin ${displayName}`);
      pinBtn.setAttribute('aria-pressed', 'false');
      pinBtn.innerHTML =
        '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
      pinBtn.addEventListener('click', () => this.togglePin(peerId));

      actions.appendChild(pinBtn);

      if (!isLocal && document.pictureInPictureEnabled) {
        const pipBtn = document.createElement('button');
        pipBtn.type = 'button';
        pipBtn.className = 'tile-action-btn';
        pipBtn.setAttribute('aria-label', `Picture in picture for ${displayName}`);
        pipBtn.innerHTML =
          '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="14" rx="2"/><rect x="12" y="10" width="7" height="5" rx="1"/></svg>';
        pipBtn.addEventListener('click', async () => {
          try {
            if (document.pictureInPictureElement === video) {
              await document.exitPictureInPicture();
            } else {
              await video.requestPictureInPicture();
            }
          } catch {
            // Ignore browser PiP restrictions
          }
        });
        actions.appendChild(pipBtn);
      }

      topBar.append(badges, actions);

      const footer = document.createElement('div');
      footer.className = 'tile-footer';

      const nameplate = document.createElement('div');
      nameplate.className = 'tile-nameplate';

      const mutedIcon = document.createElement('span');
      mutedIcon.className = 'tile-muted-icon';
      mutedIcon.setAttribute('aria-label', 'Microphone muted');
      mutedIcon.innerHTML =
        '<svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/></svg>';
      mutedIcon.hidden = true;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = isLocal ? `${displayName} (You)` : displayName;

      nameplate.append(mutedIcon, nameSpan);
      footer.appendChild(nameplate);

      tile.append(video, avatar, topBar, footer);

      record = {
        peerId,
        displayName,
        isLocal,
        tile,
        video,
        avatar,
        handBadge,
        statsBadge,
        mutedIcon,
        pinBtn,
        mediaState: {},
      };
      this.tiles.set(peerId, record);
      this.layoutTiles();
    }

    if (stream && record.video.srcObject !== stream) {
      record.video.srcObject = stream;
    }

    if (mediaState) {
      record.mediaState = { ...record.mediaState, ...mediaState };
      const hasActiveVideo =
        Boolean(record.mediaState.videoEnabled) || Boolean(record.mediaState.screenSharing);
      record.avatar.hidden = hasActiveVideo;
      record.mutedIcon.hidden = Boolean(record.mediaState.audioEnabled);
      record.handBadge.hidden = !record.mediaState.handRaised;
      record.tile.classList.toggle('is-screen', Boolean(record.mediaState.screenSharing));
    }

    return record;
  }

  setTileStats(peerId, text) {
    const record = this.tiles.get(peerId);
    if (record) {
      record.statsBadge.textContent = text;
    }
  }

  setTileSpeaking(peerId, isSpeaking) {
    const record = this.tiles.get(peerId);
    if (record) {
      record.tile.classList.toggle('is-speaking', isSpeaking);
    }
  }

  removeVideoTile(peerId) {
    const record = this.tiles.get(peerId);
    if (!record) return;
    record.video.srcObject = null;
    record.tile.remove();
    this.tiles.delete(peerId);
    if (this.pinnedPeerId === peerId) {
      this.pinnedPeerId = null;
    }
    this.layoutTiles();
  }

  togglePin(peerId) {
    this.pinnedPeerId = this.pinnedPeerId === peerId ? null : peerId;
    for (const [id, rec] of this.tiles.entries()) {
      rec.pinBtn.setAttribute('aria-pressed', String(id === this.pinnedPeerId));
    }
    this.layoutTiles();
  }

  layoutTiles() {
    const allRecords = Array.from(this.tiles.values());
    this.videoStage.dataset.count = String(Math.max(1, allRecords.length));
    this.videoStage.replaceChildren();

    if (this.pinnedPeerId && this.tiles.has(this.pinnedPeerId) && allRecords.length > 1) {
      this.videoStage.classList.add('has-pinned');
      const pinned = this.tiles.get(this.pinnedPeerId);
      const strip = document.createElement('div');
      strip.className = 'pinned-strip';

      for (const rec of allRecords) {
        if (rec.peerId !== this.pinnedPeerId) {
          strip.appendChild(rec.tile);
        }
      }
      this.videoStage.append(pinned.tile, strip);
    } else {
      this.videoStage.classList.remove('has-pinned');
      for (const rec of allRecords) {
        this.videoStage.appendChild(rec.tile);
      }
    }
  }

  renderParticipants(participants) {
    this.participantCount.textContent = String(participants.length);
    this.participantsList.replaceChildren();

    for (const p of participants) {
      const li = document.createElement('li');
      li.className = 'participant-row';

      const nameEl = document.createElement('span');
      nameEl.textContent = p.isLocal ? `${p.displayName} (You)` : p.displayName;

      const statusEl = document.createElement('span');
      statusEl.className = 'participant-status';
      const states = [];
      if (!p.mediaState?.audioEnabled) states.push('Muted');
      if (p.mediaState?.screenSharing) states.push('Sharing');
      if (p.mediaState?.handRaised) states.push('Hand raised');
      statusEl.textContent = states.join(' · ') || 'Active';

      li.append(nameEl, statusEl);
      this.participantsList.appendChild(li);
    }
  }

  appendChatMessage({ displayName, text, timestamp, isSystem = false }) {
    const item = document.createElement('div');
    item.className = 'chat-msg';

    const meta = document.createElement('div');
    meta.className = 'chat-msg-meta';

    const author = document.createElement('strong');
    author.textContent = isSystem ? 'System' : displayName;

    const time = document.createElement('time');
    time.textContent = formatTime(timestamp || Date.now());

    meta.append(author, time);

    const body = document.createElement('div');
    body.textContent = text;

    item.append(meta, body);
    this.chatMessages.appendChild(item);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  spawnReaction({ displayName, emoji }) {
    const el = document.createElement('div');
    el.className = 'floating-reaction';
    el.style.left = `${15 + Math.random() * 70}%`;

    const icon = document.createElement('span');
    icon.textContent = emoji;

    const label = document.createElement('span');
    label.textContent = displayName;

    el.append(icon, label);
    this.reactionLayer.appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  clearCallUI() {
    for (const peerId of Array.from(this.tiles.keys())) {
      this.removeVideoTile(peerId);
    }
    this.pinnedPeerId = null;
    this.chatMessages.replaceChildren();
    this.participantsList.replaceChildren();
    this.participantCount.textContent = '0';
  }
}
