import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';
import { CARDS_PER_PILE, createDeck, PILES_PER_PLAYER, shuffle, TABLE_SIZE } from './game.js';

const FIREBASE_APP_URL = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
const FIREBASE_DB_URL = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

const STALE_MS = 15 * 60 * 1000;
const HEARTBEAT_MS = 15 * 1000;
const QUEUE_STALE_MS = 45 * 1000;
const OPPONENT_TIMEOUT_MS = 15 * 1000;
const QUEUE_PATH = 'matchmaking/queues/normal';
const MATCHES_PATH = 'matchmaking/matches';
const NICK_STORAGE_KEY = 'icecream_nick';
const CONFIG_OVERRIDE_KEY = 'icecream_firebase_config';

const MASTER_DECK = createDeck();

export function cardFromId(id) {
  const base = MASTER_DECK[id];
  if (!base) {
    throw new Error(`Invalid card id: ${id}`);
  }
  return { ...base };
}

export function isCompleteCardIds(ids) {
  if (!Array.isArray(ids) || ids.length !== CARDS_PER_PILE) return false;
  const firstRank = MASTER_DECK[ids[0]]?.rank;
  if (!firstRank) return false;
  return ids.every((id) => MASTER_DECK[id]?.rank === firstRank);
}

function areAllPilesComplete(pState) {
  return (
    Array.isArray(pState?.piles) &&
    pState.piles.length === PILES_PER_PLAYER &&
    pState.piles.every((p) => isCompleteCardIds(p.c))
  );
}

export function cleanNickname(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
}

export function loadSavedNickname() {
  try {
    return cleanNickname(localStorage.getItem(NICK_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

export function saveNickname(nick) {
  const cleaned = cleanNickname(nick);
  try {
    localStorage.setItem(NICK_STORAGE_KEY, cleaned);
  } catch {
    // Ignore storage errors
  }
  return cleaned;
}

export function getEffectiveFirebaseConfig() {
  if (isFirebaseConfigured(firebaseConfig)) {
    return firebaseConfig;
  }
  try {
    const raw = localStorage.getItem(CONFIG_OVERRIDE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (isFirebaseConfigured(parsed)) return parsed;
    }
  } catch {
    // Ignore malformed override
  }
  return firebaseConfig;
}

export function saveFirebaseConfigOverride(cfg) {
  if (!isFirebaseConfigured(cfg)) return false;
  try {
    localStorage.setItem(CONFIG_OVERRIDE_KEY, JSON.stringify(cfg));
    return true;
  } catch {
    return false;
  }
}

function randomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function createInitialRoomState(round = 1, startPlaying = false, startTs = Date.now()) {
  const shuffledIds = shuffle(
    MASTER_DECK.map((c) => c.id),
    Math.random
  );
  let cursor = 0;

  const dealSide = () => {
    const piles = [];
    for (let i = 0; i < PILES_PER_PLAYER; i++) {
      const c = shuffledIds.slice(cursor, cursor + CARDS_PER_PILE);
      cursor += CARDS_PER_PILE;
      piles.push({ c, f: false, r: '' });
    }
    return { active: -1, swaps: 0, piles };
  };

  const p1 = dealSide();
  const p2 = dealSide();
  const table = shuffledIds.slice(cursor, cursor + TABLE_SIZE);

  return {
    round,
    status: startPlaying ? 'playing' : 'waiting',
    startedAt: startPlaying ? startTs : 0,
    finishedAt: 0,
    winner: 0,
    table,
    p1,
    p2,
    evt: {
      seq: 1,
      type: startPlaying ? 'start' : 'deal',
      seat: 1,
    },
  };
}

export class OnlineController {
  constructor(callbacks = {}) {
    this.callbacks = {
      onLobbyChange: callbacks.onLobbyChange || (() => {}),
      onRoomMetaChange: callbacks.onRoomMetaChange || (() => {}),
      onStateSnapshot: callbacks.onStateSnapshot || (() => {}),
      onToast: callbacks.onToast || (() => {}),
      onLeaveToMenu: callbacks.onLeaveToMenu || (() => {}),
      onChatMessage: callbacks.onChatMessage || (() => {}),
      onChatReset: callbacks.onChatReset || (() => {}),
    };
    this.unsubChat = null;

    this.sdk = null;
    this.db = null;
    this.serverOffset = 0;
    this.unsubServerOffset = null;

    this.active = false;
    this.searching = false;
    this.room = null;
    this.me = 0; // 1 | 2
    this.matched = false;
    this.allHere = false;
    this.presentCount = 0;
    this.nick = loadSavedNickname();
    this.playerNames = { 1: '', 2: '' };
    this.lastProcessedSeq = 0;
    this.currentRound = 0;

    // Matchmaking state (Pathball pattern)
    this.myIds = new Set();
    this.mm = {
      id: null,
      heartbeat: null,
      retryTimer: null,
      unsubMatch: null,
    };

    this.unsubPlayers = null;
    this.unsubNames = null;
    this.unsubState = null;
    this.opponentJoinTimeout = null;
  }

  isConfigured() {
    return isFirebaseConfigured(getEffectiveFirebaseConfig());
  }

  serverNow() {
    return Date.now() + this.serverOffset;
  }

  setNickname(nick) {
    this.nick = saveNickname(nick);
    if (this.active && this.room && this.me && this.db && this.sdk) {
      this.publishName(this.room, this.me, this.nick);
    }
    return this.nick;
  }

  getDisplayName(seat) {
    const custom = cleanNickname(this.playerNames[seat]);
    if (custom) return custom;
    return `Gracz ${seat}`;
  }

  getMyName() {
    return this.nick || this.getDisplayName(this.me || 1);
  }

  getOpponentName() {
    const oppSeat = this.me === 1 ? 2 : 1;
    return this.getDisplayName(oppSeat);
  }

  async ensureDatabase() {
    if (this.db && this.sdk) return true;

    const cfg = getEffectiveFirebaseConfig();
    if (!isFirebaseConfigured(cfg)) {
      this.callbacks.onLobbyChange({
        open: true,
        searching: false,
        needsConfig: true,
        status:
          'Brak konfiguracji Firebase (src/firebase-config.js). Wklej swój obiekt firebaseConfig poniżej lub w pliku projektu.',
      });
      return false;
    }

    try {
      const [appMod, dbMod] = await Promise.all([
        import(FIREBASE_APP_URL),
        import(FIREBASE_DB_URL),
      ]);
      const existing = appMod.getApps();
      const app = existing.length ? existing[0] : appMod.initializeApp(cfg);
      this.db = dbMod.getDatabase(app);
      this.sdk = dbMod;

      if (!this.unsubServerOffset) {
        this.unsubServerOffset = dbMod.onValue(
          dbMod.ref(this.db, '.info/serverTimeOffset'),
          (snap) => {
            this.serverOffset = snap.val() || 0;
          }
        );
      }
      return true;
    } catch (err) {
      console.error('Firebase init failed:', err);
      this.callbacks.onLobbyChange({
        open: true,
        searching: false,
        needsConfig: false,
        status: 'Nie udało się połączyć z Firebase. Sprawdź połączenie z internetem i databaseURL.',
      });
      return false;
    }
  }

  touch(code) {
    if (!this.db || !this.sdk || !code) return;
    const { ref, set, serverTimestamp } = this.sdk;
    set(ref(this.db, `rooms/${code}/lastActive`), serverTimestamp()).catch(() => {});
  }

  async cleanupStaleRooms() {
    if (!this.db || !this.sdk) return;
    const { ref, query, orderByChild, endAt, limitToFirst, get, remove } = this.sdk;
    try {
      const q = query(
        ref(this.db, 'rooms'),
        orderByChild('lastActive'),
        endAt(this.serverNow() - STALE_MS),
        limitToFirst(15)
      );
      const snap = await get(q);
      snap.forEach((child) => {
        if (!child.val()?.players) {
          remove(child.ref).catch(() => {});
        }
      });
    } catch {
      // Index may not be deployed yet; ignore non-critical cleanup errors
    }
  }

  publishName(code, seat, nick) {
    if (!this.db || !this.sdk || !code || !seat) return;
    const { ref, set, onDisconnect } = this.sdk;
    const cleaned = cleanNickname(nick);
    const nameRef = ref(this.db, `rooms/${code}/names/${seat}`);
    onDisconnect(nameRef).remove().catch(() => {});
    set(nameRef, cleaned || `Gracz ${seat}`).catch(() => {});
  }

  watchNames(code) {
    const { ref, onValue } = this.sdk;
    if (this.unsubNames) this.unsubNames();
    this.unsubNames = onValue(ref(this.db, `rooms/${code}/names`), (snap) => {
      if (this.room !== code) return;
      const data = snap.val() || {};
      this.playerNames = {
        1: cleanNickname(data[1]),
        2: cleanNickname(data[2]),
      };
      this.emitRoomMeta();
    });
  }

  watchChat(code) {
    const { ref, query, limitToLast, onChildAdded } = this.sdk;
    if (this.unsubChat) this.unsubChat();
    this.callbacks.onChatReset();
    this.unsubChat = onChildAdded(
      query(ref(this.db, `rooms/${code}/chat`), limitToLast(50)),
      (snap) => {
        if (this.room !== code || !this.active) return;
        const m = snap.val();
        if (!m || typeof m.t !== 'string') return;
        const seat = Number(m.s) || 0;
        this.callbacks.onChatMessage({
          id: snap.key,
          seat,
          name: cleanNickname(m.n) || `Gracz ${seat || '?'}`,
          text: m.t.slice(0, 140),
          ts: typeof m.ts === 'number' ? m.ts : Date.now(),
          mine: seat === this.me,
        });
      }
    );
  }

  async sendChat(rawText) {
    const text = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!text || !this.active || !this.room || !this.db || !this.sdk) return false;
    const { ref, push, serverTimestamp } = this.sdk;
    try {
      await push(ref(this.db, `rooms/${this.room}/chat`), {
        s: this.me,
        n: this.getMyName(),
        t: text,
        ts: serverTimestamp(),
      });
      this.touch(this.room);
      return true;
    } catch (err) {
      console.warn('Chat send failed:', err);
      this.callbacks.onToast('Nie udało się wysłać wiadomości.');
      return false;
    }
  }

  emitRoomMeta() {
    this.callbacks.onRoomMetaChange({
      active: this.active,
      room: this.room,
      me: this.me,
      matched: this.matched,
      allHere: this.allHere,
      present: this.presentCount,
      myName: this.getMyName(),
      opponentName: this.getOpponentName(),
    });
  }

  openLobby(status = '') {
    const needsConfig = !this.isConfigured();
    this.callbacks.onLobbyChange({
      open: true,
      searching: false,
      needsConfig,
      status:
        status ||
        (needsConfig
          ? 'Aby uruchomić grę online, wklej obiekt firebaseConfig ze swojego projektu Firebase.'
          : 'Wybierz szybki mecz albo utwórz prywatny pokój dla znajomego.'),
    });
  }

  // ===== Matchmaking Queue (Pathball pattern) =====
  async findMatch(customMessage = '') {
    if (this.searching || this.active) return;
    const ready = await this.ensureDatabase();
    if (!ready) return;

    const { ref, push, set, remove, onValue, onDisconnect, runTransaction } = this.sdk;
    this.cleanupStaleRooms();

    this.searching = true;
    const myId = push(ref(this.db, MATCHES_PATH)).key;
    this.myIds.add(myId);
    this.mm.id = myId;

    this.callbacks.onLobbyChange({
      open: true,
      searching: true,
      needsConfig: false,
      status: customMessage || 'Szukanie przeciwnika…',
    });

    let opponentId = null;
    try {
      await runTransaction(ref(this.db, QUEUE_PATH), (cur) => {
        opponentId = null;
        if (cur && cur.id && !this.myIds.has(cur.id) && this.serverNow() - cur.ts < QUEUE_STALE_MS) {
          opponentId = cur.id;
          return null;
        }
        return { id: myId, ts: this.serverNow() };
      });
    } catch (err) {
      console.warn('Queue transaction failed:', err);
      await this.stopSearch();
      this.openLobby('Nie udało się dołączyć do kolejki. Spróbuj ponownie.');
      return;
    }

    if (!this.searching || this.mm.id !== myId) return;

    if (opponentId) {
      const code = randomCode();
      await this.stopSearch();
      await set(ref(this.db, `${MATCHES_PATH}/${opponentId}`), code);
      const joined = await this.joinRoom(code, true);
      if (!joined) {
        this.openLobby('Nie udało się utworzyć pokoju meczowego. Spróbuj ponownie.');
      }
      return;
    }

    // Wait in queue for another player
    onDisconnect(ref(this.db, QUEUE_PATH)).remove().catch(() => {});
    onDisconnect(ref(this.db, `${MATCHES_PATH}/${myId}`)).remove().catch(() => {});

    this.mm.unsubMatch = onValue(ref(this.db, `${MATCHES_PATH}/${myId}`), async (snap) => {
      const code = snap.val();
      if (!code || this.mm.id !== myId) return;
      await this.stopSearch();
      remove(ref(this.db, `${MATCHES_PATH}/${myId}`)).catch(() => {});
      await this.joinRoom(code, true);
    });

    this.mm.heartbeat = setInterval(() => this.heartbeat(myId), HEARTBEAT_MS);
  }

  async heartbeat(myId) {
    if (!this.db || !this.sdk || this.mm.id !== myId || !this.searching) return;
    const { ref, runTransaction } = this.sdk;
    let mine = false;
    await runTransaction(ref(this.db, QUEUE_PATH), (cur) => {
      mine = Boolean(cur && cur.id === myId);
      if (!mine) return cur; // Do NOT return undefined (aborts when local cache is empty)
      return { id: myId, ts: this.serverNow() };
    }).catch(() => {});

    if (mine || this.mm.id !== myId) return;

    clearTimeout(this.mm.retryTimer);
    this.mm.retryTimer = setTimeout(async () => {
      if (this.mm.id !== myId || !this.searching) return;
      await this.stopSearch();
      this.findMatch();
    }, 3000);
  }

  async stopSearch() {
    const myId = this.mm.id;
    this.searching = false;
    this.mm.id = null;
    clearInterval(this.mm.heartbeat);
    clearTimeout(this.mm.retryTimer);
    this.mm.heartbeat = null;
    this.mm.retryTimer = null;
    if (this.mm.unsubMatch) {
      this.mm.unsubMatch();
      this.mm.unsubMatch = null;
    }
    if (!myId || !this.db || !this.sdk) return;

    const { ref, onDisconnect, runTransaction } = this.sdk;
    onDisconnect(ref(this.db, QUEUE_PATH)).cancel().catch(() => {});
    onDisconnect(ref(this.db, `${MATCHES_PATH}/${myId}`)).cancel().catch(() => {});
    await runTransaction(ref(this.db, QUEUE_PATH), (cur) => {
      return cur && cur.id === myId ? null : cur;
    }).catch(() => {});
  }

  async cancelSearch() {
    await this.stopSearch();
    this.openLobby();
  }

  // ===== Private Rooms (Pathball pattern) =====
  async createPrivateRoom() {
    if (this.searching || this.active) return;
    const ready = await this.ensureDatabase();
    if (!ready) return;

    this.cleanupStaleRooms();
    const code = randomCode();
    const seat = await this.joinRoom(code, false);
    if (!seat) {
      this.openLobby('Nie udało się utworzyć pokoju. Spróbuj ponownie.');
    }
  }

  async joinPrivateRoom(rawCode) {
    if (this.searching || this.active) return;
    const code = String(rawCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (code.length < 3 || code.length > 8) {
      this.openLobby('Wpisz poprawny 4-znakowy kod pokoju.');
      return;
    }

    const ready = await this.ensureDatabase();
    if (!ready) return;

    this.cleanupStaleRooms();
    const seat = await this.joinRoom(code, false);
    if (!seat) {
      this.openLobby('Ten pokój jest już pełny.');
    }
  }

  async claimSeat(code) {
    const { ref, runTransaction } = this.sdk;
    let claimed = 0;
    await runTransaction(ref(this.db, `rooms/${code}/players`), (cur) => {
      const next = cur ? { ...cur } : {};
      for (let s = 1; s <= 2; s++) {
        if (!next[s]) {
          claimed = s;
          next[s] = true;
          return next;
        }
      }
      claimed = 0;
      return; // Abort — room full
    });
    return claimed;
  }

  async joinRoom(code, matched) {
    const { ref, onValue, onDisconnect, runTransaction } = this.sdk;
    const seat = await this.claimSeat(code);
    if (!seat) return 0;

    onDisconnect(ref(this.db, `rooms/${code}/players/${seat}`)).remove().catch(() => {});

    this.active = true;
    this.room = code;
    this.me = seat;
    this.matched = matched;
    this.allHere = false;
    this.presentCount = 1;
    this.lastProcessedSeq = 0;
    this.currentRound = 0;
    this.playerNames = { 1: '', 2: '' };

    this.touch(code);
    this.publishName(code, seat, this.nick);

    // Ensure initial dealt state exists when Seat 1 creates the room
    await runTransaction(ref(this.db, `rooms/${code}/state`), (cur) => {
      if (cur) return cur;
      return createInitialRoomState(1, false, this.serverNow());
    }).catch(() => {});

    this.callbacks.onLobbyChange({
      open: false,
      searching: false,
      needsConfig: false,
      status: '',
    });
    this.emitRoomMeta();

    this.watchNames(code);
    this.watchChat(code);
    this.watchPlayers(code, matched);

    if (this.unsubState) this.unsubState();
    this.unsubState = onValue(ref(this.db, `rooms/${code}/state`), (snap) => {
      if (this.room !== code || !this.active) return;
      const state = snap.val();
      if (!state) return;
      this.callbacks.onStateSnapshot(state);
    });

    return seat;
  }

  watchPlayers(code, matched) {
    const { ref, onValue, runTransaction } = this.sdk;
    let everyoneSeen = false;
    clearTimeout(this.opponentJoinTimeout);

    if (matched) {
      this.opponentJoinTimeout = setTimeout(async () => {
        if (everyoneSeen || this.room !== code) return;
        await this.leaveRoom();
        this.findMatch('Przeciwnik się nie połączył. Szukam ponownie…');
      }, OPPONENT_TIMEOUT_MS);
    }

    if (this.unsubPlayers) this.unsubPlayers();
    this.unsubPlayers = onValue(ref(this.db, `rooms/${code}/players`), async (snap) => {
      if (this.room !== code || !this.active) return;
      const players = snap.val() || {};
      let present = 0;
      if (players[1]) present++;
      if (players[2]) present++;

      this.presentCount = present;
      this.allHere = present === 2;
      this.emitRoomMeta();

      if (this.allHere && !everyoneSeen) {
        everyoneSeen = true;
        clearTimeout(this.opponentJoinTimeout);

        // Transition room state from 'waiting' to 'playing' once both players are connected
        await runTransaction(ref(this.db, `rooms/${code}/state`), (cur) => {
          if (!cur) {
            return createInitialRoomState(1, true, this.serverNow());
          }
          if (cur.status !== 'waiting') return cur;
          return {
            ...cur,
            status: 'playing',
            startedAt: this.serverNow(),
            evt: {
              seq: (cur.evt?.seq || 0) + 1,
              type: 'start',
              seat: this.me,
            },
          };
        }).catch(() => {});

        this.callbacks.onToast(`Połączono z graczem: ${this.getOpponentName()}! Start!`);
      } else if (!this.allHere && everyoneSeen) {
        everyoneSeen = false;
        if (matched) {
          await this.leaveRoom();
          this.openLobby('Przeciwnik opuścił grę.');
        } else {
          // In a private room, reset to a fresh waiting round so another friend can join by code
          this.callbacks.onToast('Przeciwnik opuścił pokój.');
          await runTransaction(ref(this.db, `rooms/${code}/state`), (cur) => {
            const nextRound = (cur?.round || 1) + 1;
            return createInitialRoomState(nextRound, false, this.serverNow());
          }).catch(() => {});
        }
      }
    });
  }

  // ===== Atomic Gameplay Transactions =====
  async pickUpPile(pileIndex) {
    if (!this.active || !this.room || !this.allHere) return { ok: false };
    const { ref, runTransaction } = this.sdk;
    const pKey = this.me === 1 ? 'p1' : 'p2';
    let ok = false;
    let autoWin = false;

    await runTransaction(ref(this.db, `rooms/${this.room}/state`), (cur) => {
      if (!cur) return cur;
      if (cur.status !== 'playing') return;

      const pState = cur[pKey];
      const pile = pState?.piles?.[pileIndex];
      if (!pile || pile.f) return;

      ok = true;
      const nextPiles = pState.piles.map((p, idx) => ({
        c: p.c.slice(),
        f: Boolean(p.f),
        r: p.r || '',
        idx,
      }));
      const nextPState = {
        ...pState,
        active: pileIndex,
        piles: nextPiles.map(({ c, f, r }) => ({ c, f, r })),
      };

      const nextState = {
        ...cur,
        [pKey]: nextPState,
        evt: {
          seq: (cur.evt?.seq || 0) + 1,
          type: 'pickup',
          seat: this.me,
          pile: pileIndex,
        },
      };

      if (areAllPilesComplete(nextPState)) {
        autoWin = true;
        const flippedIndices = [];
        for (let i = 0; i < nextPState.piles.length; i++) {
          if (!nextPState.piles[i].f) {
            nextPState.piles[i].f = true;
            nextPState.piles[i].r = MASTER_DECK[nextPState.piles[i].c[0]].rank;
            flippedIndices.push(i);
          }
        }
        nextPState.active = -1;
        nextState.status = 'finished';
        nextState.finishedAt = this.serverNow();
        nextState.winner = this.me;
        nextState.evt = {
          seq: (cur.evt?.seq || 0) + 1,
          type: 'flip',
          seat: this.me,
          pile: pileIndex,
          rank: MASTER_DECK[nextPState.piles[pileIndex].c[0]].rank,
          newlyFlippedIndices: flippedIndices,
          gameWon: true,
          autoWin: true,
        };
      }

      return nextState;
    });

    this.touch(this.room);
    return { ok, autoWin };
  }

  async putDownPile() {
    if (!this.active || !this.room) return { ok: false };
    const { ref, runTransaction } = this.sdk;
    const pKey = this.me === 1 ? 'p1' : 'p2';
    let ok = false;

    await runTransaction(ref(this.db, `rooms/${this.room}/state`), (cur) => {
      if (!cur) return cur;
      if (cur.status !== 'playing') return;
      const pState = cur[pKey];
      if (!pState || pState.active < 0) return;
      ok = true;
      return {
        ...cur,
        [pKey]: {
          ...pState,
          active: -1,
        },
        evt: {
          seq: (cur.evt?.seq || 0) + 1,
          type: 'putdown',
          seat: this.me,
          pile: pState.active,
        },
      };
    });

    this.touch(this.room);
    return { ok };
  }

  async swapCards(handIndices, tableIndices, expectedTableIds) {
    if (!this.active || !this.room || !this.allHere) {
      return { ok: false, reason: 'not-ready' };
    }
    const { ref, runTransaction } = this.sdk;
    const pKey = this.me === 1 ? 'p1' : 'p2';
    let reason = 'aborted';
    let committed = false;

    const txResult = await runTransaction(ref(this.db, `rooms/${this.room}/state`), (cur) => {
      if (!cur) return cur;
      if (cur.status !== 'playing') {
        reason = 'not-playing';
        return;
      }

      const pState = cur[pKey];
      const activeIdx = typeof pState?.active === 'number' ? pState.active : -1;
      const activePile = pState?.piles?.[activeIdx];
      if (activeIdx < 0 || !activePile || activePile.f) {
        reason = 'no-active-pile';
        return;
      }

      if (
        !Array.isArray(cur.table) ||
        handIndices.length === 0 ||
        handIndices.length !== tableIndices.length
      ) {
        reason = 'invalid';
        return;
      }

      // Atomic race check: make sure none of the targeted table cards were just swapped by the opponent
      for (let i = 0; i < tableIndices.length; i++) {
        const ti = tableIndices[i];
        if (cur.table[ti] !== expectedTableIds[i]) {
          reason = 'snatched';
          return;
        }
      }

      const nextTable = cur.table.slice();
      const nextPiles = pState.piles.map((p) => ({
        c: p.c.slice(),
        f: Boolean(p.f),
        r: p.r || '',
      }));
      const nextHand = nextPiles[activeIdx].c;

      const inIds = [];
      const outIds = [];
      for (let i = 0; i < handIndices.length; i++) {
        const hi = handIndices[i];
        const ti = tableIndices[i];
        const fromHand = nextHand[hi];
        const fromTable = nextTable[ti];
        nextHand[hi] = fromTable;
        nextTable[ti] = fromHand;
        outIds.push(fromHand);
        inIds.push(fromTable);
      }

      const completedNow = isCompleteCardIds(nextHand);
      const nextPState = {
        ...pState,
        swaps: (pState.swaps || 0) + 1,
        piles: nextPiles,
      };

      let status = cur.status;
      let finishedAt = cur.finishedAt || 0;
      let winner = cur.winner || 0;
      let autoWin = false;
      let newlyFlippedIndices = null;

      if (completedNow && areAllPilesComplete(nextPState)) {
        autoWin = true;
        newlyFlippedIndices = [];
        for (let i = 0; i < nextPState.piles.length; i++) {
          if (!nextPState.piles[i].f) {
            nextPState.piles[i].f = true;
            nextPState.piles[i].r = MASTER_DECK[nextPState.piles[i].c[0]].rank;
            newlyFlippedIndices.push(i);
          }
        }
        nextPState.active = -1;
        status = 'finished';
        finishedAt = this.serverNow();
        winner = this.me;
      }

      reason = 'ok';
      return {
        ...cur,
        status,
        finishedAt,
        winner,
        table: nextTable,
        [pKey]: nextPState,
        evt: {
          seq: (cur.evt?.seq || 0) + 1,
          type: 'swap',
          seat: this.me,
          pile: activeIdx,
          hIdx: handIndices.slice(),
          tIdx: tableIndices.slice(),
          inIds,
          outIds,
          completedNow,
          gameWon: autoWin,
          autoWin,
          newlyFlippedIndices,
        },
      };
    });

    committed = Boolean(txResult?.committed && reason === 'ok');
    this.touch(this.room);
    return { ok: committed, reason };
  }

  async flipActivePile() {
    if (!this.active || !this.room) return { ok: false };
    const { ref, runTransaction } = this.sdk;
    const pKey = this.me === 1 ? 'p1' : 'p2';
    let committed = false;

    const txResult = await runTransaction(ref(this.db, `rooms/${this.room}/state`), (cur) => {
      if (!cur) return cur;
      if (cur.status !== 'playing') return;

      const pState = cur[pKey];
      const activeIdx = typeof pState?.active === 'number' ? pState.active : -1;
      const activePile = pState?.piles?.[activeIdx];
      if (activeIdx < 0 || !activePile || activePile.f || !isCompleteCardIds(activePile.c)) {
        return;
      }

      const nextPiles = pState.piles.map((p) => ({
        c: p.c.slice(),
        f: Boolean(p.f),
        r: p.r || '',
      }));
      const completedRank = MASTER_DECK[nextPiles[activeIdx].c[0]].rank;
      nextPiles[activeIdx].f = true;
      nextPiles[activeIdx].r = completedRank;

      const nextPState = {
        ...pState,
        active: -1,
        piles: nextPiles,
      };

      const newlyFlippedIndices = [activeIdx];
      let gameWon = nextPiles.every((p) => p.f);
      let autoWin = false;

      if (!gameWon && areAllPilesComplete(nextPState)) {
        gameWon = true;
        autoWin = true;
        for (let i = 0; i < nextPState.piles.length; i++) {
          if (!nextPState.piles[i].f) {
            nextPState.piles[i].f = true;
            nextPState.piles[i].r = MASTER_DECK[nextPState.piles[i].c[0]].rank;
            newlyFlippedIndices.push(i);
          }
        }
      }

      return {
        ...cur,
        status: gameWon ? 'finished' : cur.status,
        finishedAt: gameWon ? this.serverNow() : cur.finishedAt || 0,
        winner: gameWon ? this.me : cur.winner || 0,
        [pKey]: nextPState,
        evt: {
          seq: (cur.evt?.seq || 0) + 1,
          type: 'flip',
          seat: this.me,
          pile: activeIdx,
          rank: completedRank,
          newlyFlippedIndices,
          gameWon,
          autoWin,
        },
      };
    });

    committed = Boolean(txResult?.committed);
    this.touch(this.room);
    return { ok: committed };
  }

  async requestNewRound() {
    if (!this.active || !this.room) return { ok: false };
    const { ref, runTransaction } = this.sdk;
    const startImmediately = this.allHere;

    await runTransaction(ref(this.db, `rooms/${this.room}/state`), (cur) => {
      if (!cur) {
        return createInitialRoomState(1, startImmediately, this.serverNow());
      }
      const nextRound = (cur.round || 1) + 1;
      return createInitialRoomState(nextRound, startImmediately, this.serverNow());
    });

    this.touch(this.room);
    return { ok: true };
  }

  /**
   * Rematch / new-round vote: a new round starts only once BOTH players agree.
   * Returns { ok, started } — started=true when this vote completed the agreement.
   */
  async requestRematch() {
    if (!this.active || !this.room) return { ok: false, started: false };
    const { ref, runTransaction } = this.sdk;
    const myKey = `p${this.me}`;
    const oppKey = this.me === 1 ? 'p2' : 'p1';
    const allHere = this.allHere;
    let started = false;

    const res = await runTransaction(ref(this.db, `rooms/${this.room}/state`), (cur) => {
      started = false;
      if (!cur) {
        started = true;
        return createInitialRoomState(1, allHere, this.serverNow());
      }
      const nextRound = (cur.round || 1) + 1;
      if (!allHere) {
        // Alone in a private room: just re-deal and wait for a friend
        return createInitialRoomState(nextRound, false, this.serverNow());
      }
      if (cur.status === 'waiting') return cur;
      const votes = { ...(cur.rematch || {}), [myKey]: true };
      if (votes[oppKey]) {
        started = true;
        return createInitialRoomState(nextRound, true, this.serverNow());
      }
      return { ...cur, rematch: votes };
    }).catch(() => null);

    this.touch(this.room);
    return { ok: Boolean(res?.committed), started };
  }

  async leaveRoom() {
    if (this.searching) {
      await this.stopSearch();
    }
    if (!this.active) return;

    const code = this.room;
    const seat = this.me;

    this.active = false;
    this.room = null;
    this.me = 0;
    this.matched = false;
    this.allHere = false;
    this.presentCount = 0;
    this.lastProcessedSeq = 0;
    this.currentRound = 0;

    clearTimeout(this.opponentJoinTimeout);
    if (this.unsubPlayers) this.unsubPlayers();
    if (this.unsubNames) this.unsubNames();
    if (this.unsubState) this.unsubState();
    if (this.unsubChat) this.unsubChat();
    this.unsubPlayers = null;
    this.unsubNames = null;
    this.unsubState = null;
    this.unsubChat = null;
    this.callbacks.onChatReset();

    this.emitRoomMeta();

    if (!this.db || !this.sdk || !code || !seat) return;
    const { ref, set, remove, onDisconnect, runTransaction } = this.sdk;

    onDisconnect(ref(this.db, `rooms/${code}/players/${seat}`)).cancel().catch(() => {});
    onDisconnect(ref(this.db, `rooms/${code}/names/${seat}`)).cancel().catch(() => {});
    set(ref(this.db, `rooms/${code}/names/${seat}`), null).catch(() => {});

    try {
      const res = await runTransaction(ref(this.db, `rooms/${code}/players`), (cur) => {
        const next = cur ? { ...cur } : {};
        delete next[seat];
        return Object.keys(next).length ? next : null;
      });
      if (!res.snapshot.exists()) {
        await remove(ref(this.db, `rooms/${code}`)).catch(() => {});
      }
    } catch (err) {
      console.warn('Leave room cleanup failed:', err);
    }
  }
}
