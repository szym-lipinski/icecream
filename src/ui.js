import { BOT_CONFIGS } from './bot.js';
import { countRanks, isPileComplete } from './game.js';

export function formatTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class GameUI {
  constructor(handlers) {
    this.handlers = handlers;
    this.el = {
      playerScoreLabel: document.getElementById('player-score-label'),
      opponentScoreLabel: document.getElementById('opponent-score-label'),
      playerScore: document.getElementById('player-score'),
      botScore: document.getElementById('bot-score'),
      timer: document.getElementById('game-timer'),
      opponentZoneName: document.getElementById('opponent-zone-name'),
      botDiffBadge: document.getElementById('bot-difficulty-badge'),
      roomCodeBar: document.getElementById('room-code-bar'),
      botStatus: document.getElementById('bot-status'),
      botPiles: document.getElementById('bot-piles'),
      playerPiles: document.getElementById('player-piles'),
      tableCards: document.getElementById('table-cards'),
      handCards: document.getElementById('hand-cards'),
      handPanel: document.getElementById('hand-panel'),
      handLabel: document.getElementById('hand-label'),
      selectionReadout: document.getElementById('selection-readout'),
      toast: document.getElementById('toast-banner'),
      btnSwap: document.getElementById('btn-swap'),
      btnClear: document.getElementById('btn-clear'),
      btnFlip: document.getElementById('btn-flip'),
      btnPutdown: document.getElementById('btn-putdown'),
      btnSound: document.getElementById('btn-sound'),
      btnViewToggle: document.getElementById('btn-view-toggle'),
      btnBotMoves: document.getElementById('btn-bot-moves'),
      btnRestart: document.getElementById('btn-restart'),
      btnLeaveOnline: document.getElementById('btn-leave-online'),
      board: document.getElementById('board'),
      fxLayer: document.getElementById('fx-layer'),
      icecreamBanner: document.getElementById('icecream-banner'),
      confetti: document.getElementById('confetti-layer'),
      startOverlay: document.getElementById('start-overlay'),
      onlineLobby: document.getElementById('online-lobby'),
      lobbyStatus: document.getElementById('lobby-status'),
      lobbyChoices: document.getElementById('lobby-choices'),
      lobbyCancel: document.getElementById('lobby-cancel'),
      firebaseSetupBox: document.getElementById('firebase-setup-box'),
      rulesOverlay: document.getElementById('rules-overlay'),
      endOverlay: document.getElementById('end-overlay'),
      endEmoji: document.getElementById('end-emoji'),
      endTitle: document.getElementById('end-title'),
      endSubtitle: document.getElementById('end-subtitle'),
      statTime: document.getElementById('stat-time'),
      statScore: document.getElementById('stat-score'),
      statSwaps: document.getElementById('stat-swaps'),
      statBest: document.getElementById('stat-best'),
      bestTimeLabel: document.getElementById('best-time-label'),
      menuMode: document.getElementById('menu-mode'),
      menuBot: document.getElementById('menu-bot'),
      rematchStatus: document.getElementById('rematch-status'),
      btnPlayAgain: document.getElementById('btn-play-again'),
    };

    this.toastTimer = null;
    this.flashTableSlots = new Map(); // slotIndex -> className
    this.flashHandSlots = new Set();
    this.justFlippedPiles = new Set(); // "side:index"
    this.arrivingTableSlots = new Set(); // slotIndex hidden while flying card lands
    this.arrivingTimers = new Map(); // slotIndex -> timeoutId
    this.bannerTimer = null;
    this.pointerDrag = null;
    this.suppressClickUntil = 0;
    this.hideBotMoves = true;
    this.lastRawBotStatus = 'Gotowy do gry';
    this.onlineMeta = {
      active: false,
      room: null,
      me: 0,
      matched: false,
      allHere: false,
      present: 0,
      myName: 'Ty',
      opponentName: 'Bot',
    };
    this.roomCodeFlash = '';

    if (this.el.roomCodeBar) {
      this.el.roomCodeBar.addEventListener('click', () => {
        if (!this.onlineMeta.room || !navigator.clipboard) return;
        navigator.clipboard
          .writeText(this.onlineMeta.room)
          .then(() => {
            this.roomCodeFlash = 'Skopiowano kod!';
            this.renderRoomCodeBar();
            setTimeout(() => {
              this.roomCodeFlash = '';
              this.renderRoomCodeBar();
            }, 1300);
          })
          .catch(() => {});
      });
    }

    // Unified Pointer Events drag & drop (works on iPad/Android tablets, phones, and desktop mice)
    window.addEventListener('pointermove', (e) => this.handleGlobalPointerMove(e), {
      passive: false,
    });
    window.addEventListener('pointerup', (e) => this.handleGlobalPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.handleGlobalPointerCancel(e));
  }

  startPointerDrag(e, handIndex, card, cardEl) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!e.isPrimary) return;
    this.cleanupPointerDrag();
    const rect = cardEl.getBoundingClientRect();
    if (this.el.handCards?.setPointerCapture) {
      try {
        this.el.handCards.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignore synthetic events without active pointer registration
      }
    }
    this.pointerDrag = {
      pointerId: e.pointerId,
      handIndex,
      card,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      active: false,
      ghostEl: null,
      hoverTableIndex: null,
    };
  }

  findTableIndexAtPoint(clientX, clientY) {
    const hitEl = document.elementFromPoint(clientX, clientY);
    const directCard = hitEl ? hitEl.closest('#table-cards .playing-card') : null;
    if (directCard && directCard.dataset.tableIndex !== undefined) {
      return Number(directCard.dataset.tableIndex);
    }

    if (!this.el.tableCards) return null;
    const cards = this.el.tableCards.querySelectorAll('.playing-card');
    const pad = 10;
    let bestIdx = null;
    let bestDist = Infinity;
    cards.forEach((el, idx) => {
      const r = el.getBoundingClientRect();
      if (
        clientX >= r.left - pad &&
        clientX <= r.right + pad &&
        clientY >= r.top - pad &&
        clientY <= r.bottom + pad
      ) {
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const dist = Math.hypot(clientX - cx, clientY - cy);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = el.dataset.tableIndex !== undefined ? Number(el.dataset.tableIndex) : idx;
        }
      }
    });
    return bestIdx;
  }

  handleGlobalPointerMove(e) {
    const d = this.pointerDrag;
    if (!d || e.pointerId !== d.pointerId) return;

    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;

    if (!d.active) {
      if (Math.hypot(dx, dy) < 8) return;
      d.active = true;

      if (this.el.fxLayer) {
        const ghost = this.createPlayingCard(d.card);
        ghost.classList.add('drag-ghost-card');
        ghost.style.width = `${d.width}px`;
        ghost.style.height = `${d.height}px`;
        this.el.fxLayer.appendChild(ghost);
        d.ghostEl = ghost;
      }

      const sourceCard = this.el.handCards?.querySelectorAll('.playing-card')?.[d.handIndex];
      if (sourceCard) sourceCard.classList.add('is-dragging');
    }

    if (e.cancelable) e.preventDefault();

    if (d.ghostEl) {
      const x = e.clientX - d.offsetX;
      const y = e.clientY - d.offsetY;
      d.ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0) scale(1.05) rotate(2deg)`;
    }

    const nextHover = this.findTableIndexAtPoint(e.clientX, e.clientY);
    if (nextHover !== d.hoverTableIndex) {
      d.hoverTableIndex = nextHover;
      this.syncDragHighlightClasses();
    }
  }

  handleGlobalPointerUp(e) {
    const d = this.pointerDrag;
    if (!d || e.pointerId !== d.pointerId) return;

    const wasActive = d.active;
    const handIdx = d.handIndex;
    const dropTableIdx = wasActive
      ? this.findTableIndexAtPoint(e.clientX, e.clientY) ?? d.hoverTableIndex
      : null;
    this.cleanupPointerDrag();

    this.suppressClickUntil = Date.now() + 320;
    if (wasActive) {
      if (dropTableIdx !== null && Number.isInteger(dropTableIdx)) {
        this.handlers.onDirectSwap(handIdx, dropTableIdx);
      }
    } else {
      this.handlers.onHandCardClick(handIdx);
    }
  }

  handleGlobalPointerCancel(e) {
    const d = this.pointerDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.suppressClickUntil = Date.now() + 250;
    this.cleanupPointerDrag();
  }

  syncDragHighlightClasses() {
    const d = this.pointerDrag;
    if (this.el.tableCards) {
      this.el.tableCards.querySelectorAll('.playing-card').forEach((el, idx) => {
        el.classList.toggle('is-drop-target', Boolean(d && d.active && d.hoverTableIndex === idx));
      });
    }
    if (this.el.handCards) {
      this.el.handCards.querySelectorAll('.playing-card').forEach((el, idx) => {
        el.classList.toggle('is-dragging', Boolean(d && d.active && d.handIndex === idx));
      });
    }
  }

  cleanupPointerDrag() {
    if (this.pointerDrag) {
      if (this.el.handCards?.releasePointerCapture) {
        try {
          if (this.el.handCards.hasPointerCapture(this.pointerDrag.pointerId)) {
            this.el.handCards.releasePointerCapture(this.pointerDrag.pointerId);
          }
        } catch (_) {
          // Ignore already-released pointers
        }
      }
      if (this.pointerDrag.ghostEl) {
        this.pointerDrag.ghostEl.remove();
      }
    }
    this.pointerDrag = null;
    this.syncDragHighlightClasses();
  }

  setOnlineMeta(meta) {
    this.onlineMeta = { ...this.onlineMeta, ...meta };
    const isOnline = Boolean(this.onlineMeta.active);

    if (this.el.btnLeaveOnline) {
      this.el.btnLeaveOnline.classList.toggle('hidden', !isOnline);
    }
    if (this.el.btnRestart) {
      this.el.btnRestart.textContent = isOnline ? 'Nowa runda' : 'Nowa gra';
    }
    if (this.el.playerScoreLabel) {
      this.el.playerScoreLabel.textContent = isOnline ? this.onlineMeta.myName || 'Ty' : 'Ty';
    }
    if (this.el.opponentScoreLabel) {
      this.el.opponentScoreLabel.textContent = isOnline
        ? this.onlineMeta.opponentName || 'Gracz 2'
        : 'Bot';
    }
    if (this.el.opponentZoneName) {
      this.el.opponentZoneName.textContent = isOnline
        ? this.onlineMeta.opponentName || 'Przeciwnik'
        : 'Bot';
    }
    this.updateMovesToggleLabel();
    this.renderRoomCodeBar();
  }

  renderRoomCodeBar() {
    if (!this.el.roomCodeBar) return;
    const { active, room, matched, allHere } = this.onlineMeta;
    if (!active || !room || matched) {
      this.el.roomCodeBar.classList.add('hidden');
      return;
    }
    this.el.roomCodeBar.classList.remove('hidden');
    if (this.roomCodeFlash) {
      this.el.roomCodeBar.textContent = `Kod pokoju: ${room} · ${this.roomCodeFlash}`;
      return;
    }
    const stateLabel = allHere ? 'Przeciwnik połączony' : 'Oczekiwanie na przeciwnika…';
    this.el.roomCodeBar.textContent = `Kod pokoju: ${room} · ${stateLabel} (kliknij, aby skopiować)`;
  }

  updateMovesToggleLabel() {
    if (!this.el.btnBotMoves) return;
    const who = this.onlineMeta.active ? 'rywala' : 'bota';
    this.el.btnBotMoves.textContent = this.hideBotMoves
      ? `Ruchy ${who}: Ukryte`
      : `Ruchy ${who}: Widoczne`;
  }

  updateLobbyState({ open, searching, needsConfig, status }) {
    if (!this.el.onlineLobby) return;
    this.el.onlineLobby.classList.toggle('hidden', !open);
    if (open) {
      this.el.startOverlay.classList.add('hidden');
      this.el.endOverlay.classList.add('hidden');
    }
    if (this.el.lobbyStatus) {
      this.el.lobbyStatus.textContent = status || '';
      this.el.lobbyStatus.classList.toggle('is-searching', Boolean(searching));
    }
    if (this.el.lobbyChoices) {
      this.el.lobbyChoices.classList.toggle('hidden', Boolean(searching));
    }
    if (this.el.lobbyCancel) {
      this.el.lobbyCancel.classList.toggle('hidden', !searching);
    }
    if (this.el.firebaseSetupBox) {
      this.el.firebaseSetupBox.classList.toggle('hidden', !needsConfig);
    }
  }

  clearBotFlightAnimations() {
    for (const timer of this.arrivingTimers.values()) {
      clearTimeout(timer);
    }
    this.arrivingTimers.clear();
    this.arrivingTableSlots.clear();
    if (this.el.fxLayer) {
      this.el.fxLayer.querySelectorAll('.flying-card').forEach((el) => el.remove());
    }
    if (this.el.tableCards) {
      this.el.tableCards
        .querySelectorAll('.playing-card.is-arriving')
        .forEach((el) => el.classList.remove('is-arriving'));
    }
  }

  clearAnimations() {
    this.cleanupPointerDrag();
    this.clearBotFlightAnimations();
    if (this.bannerTimer) {
      clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }
    if (this.el.icecreamBanner) {
      this.el.icecreamBanner.classList.add('hidden');
      this.el.icecreamBanner.classList.remove('is-active', 'is-bot');
    }
  }

  /**
   * Table-slap celebration: jolts the table, bounces every card & pile upward,
   * and pops the bold "ICECREAM" callout across the center of the table.
   */
  triggerVictorySlam(winner = 'player') {
    if (this.el.icecreamBanner) {
      if (this.bannerTimer) clearTimeout(this.bannerTimer);
      this.el.icecreamBanner.classList.remove('hidden', 'is-active', 'is-bot');
      if (winner === 'bot') this.el.icecreamBanner.classList.add('is-bot');
      // Force reflow so re-triggering replays cleanly
      void this.el.icecreamBanner.offsetWidth;
      this.el.icecreamBanner.classList.add('is-active');
      this.bannerTimer = setTimeout(() => {
        this.el.icecreamBanner.classList.add('hidden');
        this.el.icecreamBanner.classList.remove('is-active', 'is-bot');
        this.bannerTimer = null;
      }, 1950);
    }

    if (this.prefersReducedMotion()) return;

    // 1) Stronger physical downward-then-upward table slap on the board
    if (this.el.board && this.el.board.animate) {
      this.el.board.animate(
        [
          { transform: 'translateY(0px)' },
          { transform: 'translateY(14px)', offset: 0.14 },
          { transform: 'translateY(-7px)', offset: 0.38 },
          { transform: 'translateY(3px)', offset: 0.62 },
          { transform: 'translateY(-1.5px)', offset: 0.82 },
          { transform: 'translateY(0px)' },
        ],
        { duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }

    // 2) Every visible card & pile bounces high off the felt with multi-bounce gravity
    const targets = document.querySelectorAll(
      '#table-cards .playing-card, #hand-cards .playing-card, .pile-stack, .flipped-fan'
    );

    targets.forEach((el, i) => {
      if (!el.animate) return;
      const lift = 38 + ((i * 11) % 26); // 38..63px energetic jump height
      const tilt = ((i % 2 === 0 ? 1 : -1) * (3.5 + (i % 4) * 1.8)).toFixed(2);
      const delay = (i * 19) % 85;
      const duration = 820 + ((i * 31) % 160);

      el.animate(
        [
          { translate: '0px 0px', rotate: '0deg' },
          { translate: `0px -${lift}px`, rotate: `${tilt}deg`, offset: 0.24 },
          { translate: '0px 0px', rotate: '0deg', offset: 0.52 },
          {
            translate: `0px -${Math.round(lift * 0.42)}px`,
            rotate: `${(-tilt * 0.5).toFixed(2)}deg`,
            offset: 0.68,
          },
          { translate: '0px 0px', rotate: '0deg', offset: 0.83 },
          {
            translate: `0px -${Math.round(lift * 0.15)}px`,
            rotate: `${(tilt * 0.22).toFixed(2)}deg`,
            offset: 0.92,
          },
          { translate: '0px 0px', rotate: '0deg' },
        ],
        {
          duration,
          delay,
          easing: 'cubic-bezier(0.22, 0.88, 0.36, 1)',
        }
      );
    });
  }

  prefersReducedMotion() {
    return (
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  /**
   * Animates bot exchanging cards between botPileIndex and tableIndices.
   * Must be called BEFORE re-rendering so pre-swap table card positions are intact.
   */
  animateBotSwap(botPileIndex, tableIndices, takenFromTable, placedOnTable) {
    if (!this.el.fxLayer || this.prefersReducedMotion()) {
      this.markTableFlash(tableIndices, 'flash-bot');
      return;
    }

    const tableEls = this.el.tableCards.querySelectorAll('.playing-card');
    if (tableEls.length === 0 || !this.el.botPiles) {
      this.markTableFlash(tableIndices, 'flash-bot');
      return;
    }

    let pileCenterX;
    let pileCenterY;

    if (this.hideBotMoves) {
      // Fly to/from the bot's unseen hand across the top-center of the table
      // without revealing which of the 6 stacks (#1..#6) the bot is holding!
      const botRowRect = this.el.botPiles.getBoundingClientRect();
      pileCenterX = botRowRect.left + botRowRect.width / 2;
      pileCenterY = Math.max(24, botRowRect.top + botRowRect.height * 0.35);
    } else {
      const botPileEl = this.el.botPiles.querySelector(`.pile-slot[data-index="${botPileIndex}"]`);
      if (!botPileEl) {
        this.markTableFlash(tableIndices, 'flash-bot');
        return;
      }
      const pileRect = botPileEl.getBoundingClientRect();
      pileCenterX = pileRect.left + pileRect.width / 2;
      pileCenterY = pileRect.top + pileRect.height / 2;
    }

    const durationMs = 560;
    const placeDelayMs = 80;

    tableIndices.forEach((ti, idx) => {
      const targetEl = tableEls[ti];
      const oldCard = takenFromTable[idx];
      const newCard = placedOnTable[idx];
      if (!targetEl || !oldCard || !newCard) return;

      const tRect = targetEl.getBoundingClientRect();
      const cardW = tRect.width;
      const cardH = tRect.height;
      const targetCenterX = tRect.left + cardW / 2;
      const targetCenterY = tRect.top + cardH / 2;

      const dxToPile = pileCenterX - targetCenterX;
      const dyToPile = pileCenterY - targetCenterY;
      const stagger = idx * 85;

      // Hide arriving slot while flying card is in transit
      this.arrivingTableSlots.add(ti);
      if (this.arrivingTimers.has(ti)) clearTimeout(this.arrivingTimers.get(ti));
      const revealTimer = setTimeout(() => {
        this.arrivingTableSlots.delete(ti);
        this.arrivingTimers.delete(ti);
        const liveCard = this.el.tableCards.querySelectorAll('.playing-card')[ti];
        if (liveCard) {
          liveCard.classList.remove('is-arriving');
          liveCard.classList.add('flash-bot');
          setTimeout(() => liveCard.classList.remove('flash-bot'), 420);
        }
      }, durationMs + placeDelayMs + stagger);
      this.arrivingTimers.set(ti, revealTimer);

      // 1) Old table card glides UP from table slot -> bot pile (face-up)
      const takeWrap = document.createElement('div');
      takeWrap.className = 'flying-card';
      takeWrap.style.width = `${cardW}px`;
      takeWrap.style.height = `${cardH}px`;
      takeWrap.style.left = `${tRect.left}px`;
      takeWrap.style.top = `${tRect.top}px`;
      takeWrap.appendChild(this.createPlayingCard(oldCard));
      this.el.fxLayer.appendChild(takeWrap);

      const takeAnim = takeWrap.animate(
        [
          { transform: 'translate(0px, 0px) scale(1) rotate(0deg)', opacity: 1 },
          {
            transform: `translate(${dxToPile * 0.45}px, ${dyToPile * 0.45 - 18}px) scale(0.84) rotate(-8deg)`,
            opacity: 0.96,
            offset: 0.5,
          },
          {
            transform: `translate(${dxToPile}px, ${dyToPile}px) scale(0.46) rotate(-14deg)`,
            opacity: 0.15,
          },
        ],
        {
          duration: durationMs - 40,
          delay: stagger,
          easing: 'cubic-bezier(0.32, 0.04, 0.25, 1)',
          fill: 'forwards',
        }
      );
      takeAnim.onfinish = () => takeWrap.remove();
      setTimeout(() => takeWrap.remove(), durationMs + stagger + 120);

      // 2) New card emerges from bot pile (blue card back), glides DOWN & flips onto table slot
      const placeWrap = document.createElement('div');
      placeWrap.className = 'flying-card';
      placeWrap.style.width = `${cardW}px`;
      placeWrap.style.height = `${cardH}px`;
      placeWrap.style.left = `${tRect.left}px`;
      placeWrap.style.top = `${tRect.top}px`;

      const inner = document.createElement('div');
      inner.className = 'flying-card-inner';

      const backFace = document.createElement('div');
      backFace.className = 'flying-card-face back';
      backFace.innerHTML = `<span class="pile-stack-emblem">♠</span>`;

      const frontFace = document.createElement('div');
      frontFace.className = 'flying-card-face front';
      frontFace.appendChild(this.createPlayingCard(newCard));

      inner.appendChild(backFace);
      inner.appendChild(frontFace);
      placeWrap.appendChild(inner);
      this.el.fxLayer.appendChild(placeWrap);

      const placeAnim = placeWrap.animate(
        [
          {
            transform: `translate(${dxToPile}px, ${dyToPile}px) scale(0.48) rotate(12deg)`,
            opacity: 0.92,
          },
          {
            transform: `translate(${dxToPile * 0.42}px, ${dyToPile * 0.42 - 14}px) scale(0.92) rotate(4deg)`,
            opacity: 1,
            offset: 0.55,
          },
          {
            transform: 'translate(0px, 0px) scale(1) rotate(0deg)',
            opacity: 1,
          },
        ],
        {
          duration: durationMs,
          delay: placeDelayMs + stagger,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'forwards',
        }
      );

      // Flip 3D card face midway through flight
      setTimeout(() => {
        placeWrap.classList.add('is-to-table');
      }, placeDelayMs + stagger + 60);

      placeAnim.onfinish = () => placeWrap.remove();
      setTimeout(() => placeWrap.remove(), durationMs + placeDelayMs + stagger + 140);
    });
  }

  setHideBotMoves(hidden) {
    this.hideBotMoves = Boolean(hidden);
    document.body.dataset.botMoves = this.hideBotMoves ? 'hidden' : 'visible';
    this.updateMovesToggleLabel();
    if (this.el.btnBotMoves) {
      this.el.btnBotMoves.title = this.hideBotMoves
        ? 'Domyślnie ukryte stosy: nie widać, który stos przeciwnik sprawdza (tylko gotowe odwrócone stosy).'
        : 'Podgląd sprawdzanych stosów przeciwnika jest widoczny.';
    }
    if (this.hideBotMoves) {
      this.el.botStatus.textContent = 'Tylko gotowe stosy';
    } else {
      this.el.botStatus.textContent = this.lastRawBotStatus || 'Gotowy do gry';
    }
  }

  updateViewMode(mode) {
    const isFan = mode === 'fan';
    document.body.dataset.handView = isFan ? 'fan' : 'flat';
    if (this.el.btnViewToggle) {
      this.el.btnViewToggle.textContent = isFan ? 'Widok: Wachlarz' : 'Widok: Stół';
      this.el.btnViewToggle.title = isFan
        ? 'Przełącz na płaski układ kart na stole'
        : 'Przełącz na widok kart trzymanych w ręce (wachlarz)';
    }
  }

  updateSoundIcon(enabled) {
    this.el.btnSound.innerHTML = enabled
      ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`
      : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
    this.el.btnSound.title = enabled ? 'Wycisz dźwięk' : 'Włącz dźwięk';
    this.el.btnSound.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  }

  setBotStatus(message, opts = {}) {
    this.lastRawBotStatus = message;
    if (this.hideBotMoves && !opts.forceVisible) {
      return;
    }
    this.el.botStatus.textContent = message;
  }

  showToast(message, durationMs = 1700) {
    this.el.toast.textContent = message;
    this.el.toast.classList.add('visible');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.toast.classList.remove('visible');
    }, durationMs);
  }

  markTableFlash(indices, className) {
    for (const i of indices) {
      this.flashTableSlots.set(i, className);
    }
    setTimeout(() => {
      for (const i of indices) {
        if (this.flashTableSlots.get(i) === className) {
          this.flashTableSlots.delete(i);
        }
      }
    }, 460);
  }

  markHandFlash(indices) {
    for (const i of indices) {
      this.flashHandSlots.add(i);
    }
    setTimeout(() => {
      for (const i of indices) {
        this.flashHandSlots.delete(i);
      }
    }, 460);
  }

  markFlipped(side, index) {
    const key = `${side}:${index}`;
    this.justFlippedPiles.add(key);
    setTimeout(() => {
      this.justFlippedPiles.delete(key);
    }, 600);
  }

  updateTimer(ms) {
    this.el.timer.textContent = formatTime(ms);
  }

  createPlayingCard(card, opts = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `playing-card ${card.color}`;
    if (opts.selected) btn.classList.add('is-selected');
    if (opts.hintMatch) btn.classList.add('is-hint-match');
    if (opts.flashClass) btn.classList.add(opts.flashClass);

    btn.setAttribute('aria-label', `${card.rank} ${card.suitLabel}`);

    btn.innerHTML = `
      <span class="card-corner top">
        <span class="card-rank">${card.rank}</span>
        <span class="card-suit-sm">${card.symbol}</span>
      </span>
      <span class="card-center">
        <span class="card-suit-lg">${card.symbol}</span>
      </span>
      <span class="card-corner bottom">
        <span class="card-rank">${card.rank}</span>
        <span class="card-suit-sm">${card.symbol}</span>
      </span>
    `;

    if (opts.groupCount && opts.groupCount >= 2) {
      const badge = document.createElement('span');
      badge.className = `card-group-badge count-${opts.groupCount}`;
      badge.textContent = `×${opts.groupCount}`;
      badge.title = `${opts.groupCount} takie same karty w ręce`;
      btn.appendChild(badge);
    }

    if (opts.selectOrder) {
      const chip = document.createElement('span');
      chip.className = 'select-order-chip';
      chip.textContent = String(opts.selectOrder);
      btn.appendChild(chip);
    }

    return btn;
  }

  renderPileSlot(side, pile, isActive, isCompleteHeld) {
    const slot = document.createElement('div');
    slot.className = `pile-slot ${side}-pile`;
    slot.dataset.side = side;
    slot.dataset.index = String(pile.index);

    if (isActive) slot.classList.add('is-active');
    if (isCompleteHeld) slot.classList.add('is-complete-held');
    if (pile.flipped) slot.classList.add('is-flipped');
    if (this.justFlippedPiles.has(`${side}:${pile.index}`)) {
      slot.classList.add('just-flipped');
    }

    const key = document.createElement('span');
    key.className = 'pile-key';
    key.textContent = String(pile.index + 1);
    slot.appendChild(key);

    if (pile.flipped) {
      const fan = document.createElement('div');
      fan.className = 'flipped-fan';
      for (const card of pile.cards) {
        const mc = document.createElement('div');
        mc.className = `mini-card ${card.color}`;
        mc.innerHTML = `<span class="mini-rank">${card.rank}</span><span class="mini-suit">${card.symbol}</span>`;
        fan.appendChild(mc);
      }
      slot.appendChild(fan);

      const badge = document.createElement('span');
      badge.className = 'flipped-badge';
      badge.textContent = `4× ${pile.completedRank}`;
      slot.appendChild(badge);
    } else if (isActive) {
      const label = document.createElement('div');
      label.className = 'pile-empty-label';
      label.textContent =
        side === 'player'
          ? isCompleteHeld
            ? 'Odwróć!'
            : 'W ręce'
          : 'Sprawdza...';
      slot.appendChild(label);
    } else {
      const stack = document.createElement('div');
      stack.className = 'pile-stack';
      const emblem = side === 'player' ? '♥' : '♠';
      stack.innerHTML = `
        <div class="pile-stack-layer"></div>
        <div class="pile-stack-layer"></div>
        <div class="pile-stack-layer"><span class="pile-stack-emblem">${emblem}</span></div>
      `;
      slot.appendChild(stack);
    }

    if (side === 'player' && !pile.flipped) {
      slot.setAttribute('role', 'button');
      slot.tabIndex = 0;
      slot.setAttribute(
        'aria-label',
        isActive
          ? isCompleteHeld
            ? `Odwróć gotowy stos ${pile.index + 1}`
            : `Odłóż stos ${pile.index + 1}`
          : `Podnieś stos ${pile.index + 1}`
      );
      slot.addEventListener('click', () => this.handlers.onPileClick(pile.index));
      slot.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.handlers.onPileClick(pile.index);
        }
      });
    }

    return slot;
  }

  render(game, selection) {
    const playerDone = game.getCompletedCount('player');
    const botDone = game.getCompletedCount('bot');
    this.el.playerScore.textContent = `${playerDone}/6`;
    this.el.botScore.textContent = `${botDone}/6`;
    this.updateTimer(game.getElapsedMs());

    const diffCfg = BOT_CONFIGS[game.difficulty] || BOT_CONFIGS.medium;
    if (this.onlineMeta.active) {
      this.el.botDiffBadge.textContent = this.onlineMeta.matched ? 'Szybki mecz' : 'Online';
    } else {
      this.el.botDiffBadge.textContent = diffCfg.label;
    }

    const activePlayerPile = game.getActivePile('player');
    const playerCompleteHeld = activePlayerPile ? isPileComplete(activePlayerPile.cards) : false;

    // Render bot piles (in default hidden-moves mode, only flipped completed stacks are revealed)
    this.el.botPiles.innerHTML = '';
    for (const pile of game.piles.bot) {
      const isActive = !this.hideBotMoves && game.activePileIndex.bot === pile.index;
      this.el.botPiles.appendChild(this.renderPileSlot('bot', pile, isActive, false));
    }

    // Render player piles
    this.el.playerPiles.innerHTML = '';
    for (const pile of game.piles.player) {
      const isActive = game.activePileIndex.player === pile.index;
      this.el.playerPiles.appendChild(
        this.renderPileSlot('player', pile, isActive, isActive && playerCompleteHeld)
      );
    }

    // Determine ranks in player's hand for subtle table match hints
    const handRankCounts = activePlayerPile ? countRanks(activePlayerPile.cards) : new Map();

    // Render center table cards
    this.el.tableCards.innerHTML = '';
    game.table.forEach((card, idx) => {
      const selIdx = selection.table.indexOf(idx);
      const isSelected = selIdx !== -1;
      const hintMatch =
        activePlayerPile && !playerCompleteHeld && handRankCounts.has(card.rank);
      const flashClass = this.flashTableSlots.get(idx) || null;
      const isArriving = this.arrivingTableSlots.has(idx);

      const cardEl = this.createPlayingCard(card, {
        selected: isSelected,
        hintMatch,
        flashClass,
        selectOrder: isSelected ? selIdx + 1 : 0,
      });
      cardEl.dataset.tableIndex = String(idx);
      if (isArriving) cardEl.classList.add('is-arriving');
      if (this.pointerDrag?.active && this.pointerDrag.hoverTableIndex === idx) {
        cardEl.classList.add('is-drop-target');
      }

      cardEl.addEventListener('click', () => {
        if (Date.now() < this.suppressClickUntil) return;
        this.handlers.onTableCardClick(idx);
      });
      cardEl.addEventListener('dblclick', () => this.handlers.onTableCardDblClick(idx));

      this.el.tableCards.appendChild(cardEl);
    });

    // Render player hand
    this.el.handCards.innerHTML = '';
    this.el.handPanel.classList.toggle('is-complete', playerCompleteHeld);

    if (!activePlayerPile) {
      this.el.handLabel.textContent = 'W ręce: brak stosu';
      this.el.btnFlip.classList.add('hidden');
      this.el.btnPutdown.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'hand-empty-state';
      empty.innerHTML = `
        <div>Kliknij jeden z Twoich stosów poniżej, aby wziąć go do ręki</div>
        <span>Możesz też użyć klawiszy 1–6</span>
      `;
      this.el.handCards.appendChild(empty);
    } else {
      const pileNum = activePlayerPile.index + 1;
      if (playerCompleteHeld) {
        this.el.handLabel.textContent = `Stos #${pileNum} gotowy! (4× ${activePlayerPile.cards[0].rank})`;
        this.el.btnFlip.classList.remove('hidden');
        this.el.btnPutdown.classList.add('hidden');
      } else {
        this.el.handLabel.textContent = `W ręce: stos #${pileNum}`;
        this.el.btnFlip.classList.add('hidden');
        this.el.btnPutdown.classList.remove('hidden');
      }

      activePlayerPile.cards.forEach((card, idx) => {
        const selIdx = selection.hand.indexOf(idx);
        const isSelected = selIdx !== -1;
        const groupCount = handRankCounts.get(card.rank) || 1;
        const flashClass = this.flashHandSlots.has(idx) ? 'flash-player' : null;

        const cardEl = this.createPlayingCard(card, {
          selected: isSelected,
          groupCount,
          flashClass,
          selectOrder: isSelected ? selIdx + 1 : 0,
        });

        cardEl.draggable = false;
        if (this.pointerDrag?.active && this.pointerDrag.handIndex === idx) {
          cardEl.classList.add('is-dragging');
        }
        if (!playerCompleteHeld) {
          cardEl.addEventListener('pointerdown', (e) =>
            this.startPointerDrag(e, idx, card, cardEl)
          );
        }
        cardEl.addEventListener('click', () => {
          if (Date.now() < this.suppressClickUntil) return;
          this.handlers.onHandCardClick(idx);
        });

        this.el.handCards.appendChild(cardEl);
      });
    }

    // Update Action Bar
    const hCount = selection.hand.length;
    const tCount = selection.table.length;
    const canSwap = activePlayerPile && !playerCompleteHeld && hCount > 0 && hCount === tCount;

    this.el.btnClear.disabled = hCount === 0 && tCount === 0;
    this.el.btnSwap.disabled = !canSwap;
    this.el.btnSwap.classList.toggle('is-ready', canSwap);

    if (canSwap) {
      this.el.btnSwap.innerHTML = `Wymień (${hCount}↔${tCount}) <span class="kbd">Spacja</span>`;
    } else {
      this.el.btnSwap.innerHTML = `Wymień <span class="kbd">Spacja</span>`;
    }

    if (!activePlayerPile) {
      if (this.onlineMeta.active && !this.onlineMeta.allHere) {
        this.el.selectionReadout.textContent =
          'Oczekiwanie na dołączenie drugiego gracza do pokoju…';
      } else {
        this.el.selectionReadout.textContent = 'Wybierz stos (1–6), aby wymienić karty';
      }
    } else if (playerCompleteHeld) {
      this.el.selectionReadout.innerHTML =
        '<strong>Świetnie!</strong> Masz 4 takie same karty — odwróć stos!';
    } else if (hCount === 0 && tCount === 0) {
      this.el.selectionReadout.textContent =
        'Zaznacz karty w ręce i na stole (lub przeciągnij 1↔1)';
    } else if (hCount === tCount) {
      this.el.selectionReadout.innerHTML = `Gotowe do wymiany: <strong>${hCount}</strong> z ręki ↔ <strong>${tCount}</strong> ze stołu`;
    } else {
      this.el.selectionReadout.innerHTML = `Ręka: <strong>${hCount}</strong> · Stół: <strong>${tCount}</strong> (dobierz równą liczbę)`;
    }
  }

  updateBestTimeDisplay(bestMs, diffLabel) {
    if (bestMs) {
      this.el.bestTimeLabel.textContent = `Najlepszy czas (${diffLabel}): ${formatTime(bestMs)}`;
    } else {
      this.el.bestTimeLabel.textContent = 'Open Source · Licencja MIT';
    }
  }

  showStartPanel(panel = 'mode') {
    if (this.el.menuMode) this.el.menuMode.classList.toggle('hidden', panel !== 'mode');
    if (this.el.menuBot) this.el.menuBot.classList.toggle('hidden', panel !== 'bot');
  }

  showStartModal(panel = 'mode') {
    this.showStartPanel(panel);
    this.el.startOverlay.classList.remove('hidden');
    this.el.endOverlay.classList.add('hidden');
    this.el.rulesOverlay.classList.add('hidden');
    if (this.el.onlineLobby) this.el.onlineLobby.classList.add('hidden');
  }

  hideStartModal() {
    this.el.startOverlay.classList.add('hidden');
  }

  showRulesModal() {
    this.el.rulesOverlay.classList.remove('hidden');
  }

  hideRulesModal() {
    this.el.rulesOverlay.classList.add('hidden');
  }

  showEndModal({
    winner,
    elapsedMs,
    playerDone,
    botDone,
    playerSwaps,
    bestMs,
    difficulty,
    isOnline = false,
    opponentName = 'Bot',
  }) {
    const diffCfg = BOT_CONFIGS[difficulty] || BOT_CONFIGS.medium;
    const rivalLabel = isOnline ? opponentName : `bota (${diffCfg.label})`;
    if (winner === 'player') {
      this.el.endEmoji.textContent = '♛';
      this.el.endTitle.textContent = 'Wygrałeś!';
      this.el.endSubtitle.textContent = `Pokonałeś ${rivalLabel} i skompletowałeś wszystkie 6 stosów!`;
      this.launchConfetti();
    } else {
      this.el.endEmoji.textContent = '♠';
      this.el.endTitle.textContent = isOnline ? `${opponentName} wygrywa!` : 'Bot wygrał!';
      this.el.endSubtitle.textContent = isOnline
        ? `Tym razem ${opponentName} był szybszy. Czas na rewanż!`
        : `Tym razem bot (${diffCfg.label}) był szybszy. Spróbujesz rewanżu?`;
    }

    const btnChangeDiff = document.getElementById('btn-change-diff');
    if (btnChangeDiff) {
      btnChangeDiff.textContent = isOnline ? 'Nie, wróć do lobby' : 'Nie, wróć do menu';
    }
    this.setRematchState({ myVote: false, oppVote: false, opponentName });

    this.el.statTime.textContent = formatTime(elapsedMs);
    this.el.statScore.textContent = `${playerDone} : ${botDone}`;
    this.el.statSwaps.textContent = String(playerSwaps);
    this.el.statBest.textContent = bestMs ? formatTime(bestMs) : '—';
    this.el.endOverlay.classList.remove('hidden');
  }

  hideEndModal() {
    this.el.endOverlay.classList.add('hidden');
  }

  setRematchState({ myVote = false, oppVote = false, opponentName = 'Przeciwnik' } = {}) {
    const st = this.el.rematchStatus;
    const btn = this.el.btnPlayAgain;
    if (!st || !btn) return;
    if (myVote) {
      st.textContent = oppVote ? 'Obaj gracze się zgodzili — startujemy!' : `Czekam na decyzję: ${opponentName}…`;
      st.classList.remove('hidden');
      st.classList.toggle('is-opponent-ready', false);
      btn.disabled = true;
      btn.textContent = 'Czekam na rywala…';
    } else if (oppVote) {
      st.textContent = `${opponentName} chce rewanżu!`;
      st.classList.remove('hidden');
      st.classList.toggle('is-opponent-ready', true);
      btn.disabled = false;
      btn.textContent = 'Tak, rewanż!';
    } else {
      st.textContent = '';
      st.classList.add('hidden');
      st.classList.remove('is-opponent-ready');
      btn.disabled = false;
      btn.textContent = 'Tak, rewanż!';
    }
  }

  launchConfetti() {
    const colors = ['#ecd08b', '#fdfbf6', '#be1e2d', '#45c486', '#20447c'];
    this.el.confetti.innerHTML = '';
    for (let i = 0; i < 48; i++) {
      const piece = document.createElement('div');
      piece.className = 'confetti-piece';
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDuration = `${2.2 + Math.random() * 2.1}s`;
      piece.style.animationDelay = `${Math.random() * 0.45}s`;
      piece.style.transform = `rotate(${Math.random() * 360}deg)`;
      this.el.confetti.appendChild(piece);
    }
    setTimeout(() => {
      this.el.confetti.innerHTML = '';
    }, 4800);
  }
}
