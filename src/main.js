import { sound } from './audio.js';
import { BOT_CONFIGS, IcecreamBot } from './bot.js';
import { IcecreamGame, isPileComplete } from './game.js';
import {
  cardFromId,
  loadSavedNickname,
  OnlineController,
  saveFirebaseConfigOverride,
} from './online.js';
import { GameUI } from './ui.js';
import { ChatUI } from './chat.js';

const BEST_TIME_KEY = (diff) => `icecream_best_ms_${diff}`;
const HAND_VIEW_KEY = 'icecream_hand_view';
const BOT_MOVES_KEY = 'icecream_bot_moves';

function loadHandView() {
  try {
    return localStorage.getItem(HAND_VIEW_KEY) === 'flat' ? 'flat' : 'fan';
  } catch {
    return 'fan';
  }
}

function saveHandView(mode) {
  try {
    localStorage.setItem(HAND_VIEW_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

function loadHideBotMoves() {
  try {
    return localStorage.getItem(BOT_MOVES_KEY) !== 'visible';
  } catch {
    return true;
  }
}

function saveHideBotMoves(hidden) {
  try {
    localStorage.setItem(BOT_MOVES_KEY, hidden ? 'hidden' : 'visible');
  } catch {
    // Ignore storage errors
  }
}

function loadBestTime(diff) {
  try {
    const raw = localStorage.getItem(BEST_TIME_KEY(diff));
    const val = raw ? Number(raw) : 0;
    return Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

function saveBestTime(diff, ms) {
  const prev = loadBestTime(diff);
  if (prev === null || ms < prev) {
    try {
      localStorage.setItem(BEST_TIME_KEY(diff), String(Math.round(ms)));
    } catch {
      // Ignore storage errors
    }
    return Math.round(ms);
  }
  return prev;
}

function parseFlexibleFirebaseConfig(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === 'object') return obj;
  } catch {
    // Fall back to parsing JS object literal pasted from Firebase Console
  }

  const keys = [
    'apiKey',
    'authDomain',
    'databaseURL',
    'projectId',
    'storageBucket',
    'messagingSenderId',
    'appId',
  ];
  const extracted = {};
  for (const key of keys) {
    const match = text.match(new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`));
    if (match) extracted[key] = match[1].trim();
  }
  return Object.keys(extracted).length ? extracted : null;
}

const selection = {
  hand: [],
  table: [],
};

let selectedDifficulty = 'medium';
let handView = loadHandView();
let hideBotMoves = loadHideBotMoves();
let timerInterval = null;
let endModalTimer = null;
let onlineStartServerTs = 0;
let game = null;
let bot = null;
let online = null;
let lastOppRematchVote = false;

function clearSelection() {
  selection.hand = [];
  selection.table = [];
}

function getCurrentElapsedMs() {
  if (online && online.active) {
    if (game.status === 'playing' && onlineStartServerTs > 0) {
      return Math.max(0, online.serverNow() - onlineStartServerTs);
    }
    return game.elapsedMs;
  }
  return game.getElapsedMs();
}

function renderNow() {
  if (!game) return;
  ui.render(game, selection);
  if (online && online.active) {
    ui.updateTimer(getCurrentElapsedMs());
  }
}

const ui = new GameUI({
  onPileClick: handlePileClick,
  onHandCardClick: handleHandCardClick,
  onTableCardClick: handleTableCardClick,
  onTableCardDblClick: handleTableCardDblClick,
  onDirectSwap: handleDirectSwap,
});

game = new IcecreamGame({
  difficulty: selectedDifficulty,
  onChange: handleGameEvent,
});

bot = new IcecreamBot(game, {
  side: 'bot',
  onStatus: (msg) => ui.setBotStatus(msg),
});

const chat = new ChatUI({
  onSend: (text) => (online ? online.sendChat(text) : false),
  onIncoming: () => {
    if (!chat.isOpen()) sound.select();
  },
});

online = new OnlineController({
  onLobbyChange: (lobbyState) => {
    ui.updateLobbyState(lobbyState);
  },
  onRoomMetaChange: (meta) => {
    ui.setOnlineMeta(meta);
    chat.setAvailable(meta.active);
    renderNow();
  },
  onChatMessage: (msg) => {
    chat.addMessage(msg);
  },
  onChatReset: () => {
    chat.reset();
  },
  onStateSnapshot: (state) => {
    applyOnlineState(state);
  },
  onToast: (msg) => {
    ui.showToast(msg, 2200);
  },
});

function applyOnlineState(state) {
  if (!online.active || !state) return;

  const isNewRound = state.round !== online.currentRound;
  const evt = state.evt || { seq: 0, type: '' };
  const isNewEvent = !isNewRound && evt.seq > online.lastProcessedSeq;

  if (isNewRound) {
    online.currentRound = state.round || 1;
    online.lastProcessedSeq = evt.seq || 0;
    clearSelection();
    ui.clearAnimations();
    ui.hideEndModal();
    if (endModalTimer) {
      clearTimeout(endModalTimer);
      endModalTimer = null;
    }
    ui.setBotStatus(
      hideBotMoves ? 'Tylko gotowe stosy' : `${online.getOpponentName()} gotowy do gry`,
      { forceVisible: true }
    );
  }

  // Trigger opponent table-swap flight animation BEFORE overwriting game.table
  if (isNewEvent && evt.type === 'swap' && evt.seat !== online.me) {
    const tIndices = Array.isArray(evt.tIdx) ? evt.tIdx : [];
    const inCards = (evt.inIds || []).map(cardFromId);
    const outCards = (evt.outIds || []).map(cardFromId);
    ui.animateBotSwap(evt.pile ?? 0, tIndices, inCards, outCards);

    const snatched = selection.table.filter((ti) => tIndices.includes(ti));
    if (snatched.length > 0) {
      selection.table = selection.table.filter((ti) => !tIndices.includes(ti));
      ui.showToast(`${online.getOpponentName()} Cię uprzedził!`);
      sound.snatched();
    } else {
      sound.swapBot();
    }

    ui.setBotStatus(
      tIndices.length === 1
        ? `${online.getOpponentName()} wymienił 1 kartę (stos #${(evt.pile ?? 0) + 1})`
        : `${online.getOpponentName()} wymienił ${tIndices.length} karty (stos #${(evt.pile ?? 0) + 1})`
    );
  } else if (isNewEvent && evt.type === 'pickup' && evt.seat !== online.me) {
    ui.setBotStatus(`${online.getOpponentName()} przegląda stos #${(evt.pile ?? 0) + 1}`);
  } else if (isNewEvent && evt.type === 'putdown' && evt.seat !== online.me) {
    ui.setBotStatus(`${online.getOpponentName()} odkłada stos #${(evt.pile ?? 0) + 1}`);
  }

  // Map p1/p2 to local player (bottom) vs opponent (top)
  const mySideState = online.me === 1 ? state.p1 : state.p2;
  const oppSideState = online.me === 1 ? state.p2 : state.p1;
  if (!mySideState || !oppSideState || !Array.isArray(state.table)) return;

  const prevActive = game.activePileIndex.player;
  const nextActive = typeof mySideState.active === 'number' && mySideState.active >= 0 ? mySideState.active : null;
  if (prevActive !== nextActive) {
    clearSelection();
  }

  game.piles.player = mySideState.piles.map((p, index) => ({
    index,
    cards: p.c.map(cardFromId),
    flipped: Boolean(p.f),
    completedRank: p.r || (p.f ? cardFromId(p.c[0]).rank : null),
    flippedAt: null,
  }));

  game.piles.bot = oppSideState.piles.map((p, index) => ({
    index,
    cards: p.c.map(cardFromId),
    flipped: Boolean(p.f),
    completedRank: p.r || (p.f ? cardFromId(p.c[0]).rank : null),
    flippedAt: null,
  }));

  game.table = state.table.map(cardFromId);
  game.activePileIndex.player = nextActive;
  game.activePileIndex.bot =
    typeof oppSideState.active === 'number' && oppSideState.active >= 0
      ? oppSideState.active
      : null;
  game.stats.playerSwaps = mySideState.swaps || 0;
  game.stats.botSwaps = oppSideState.swaps || 0;

  // Rematch / new-round votes (a new round starts only when both players agree)
  const votes = state.rematch || {};
  const myVote = Boolean(votes[`p${online.me}`]);
  const oppVote = Boolean(votes[online.me === 1 ? 'p2' : 'p1']);
  if (oppVote && !lastOppRematchVote && !myVote) {
    ui.showToast(
      state.status === 'finished'
        ? `${online.getOpponentName()} chce rewanżu!`
        : `${online.getOpponentName()} proponuje nową rundę (kliknij „Nowa runda”)`,
      3200
    );
  }
  lastOppRematchVote = oppVote;
  ui.setRematchState({ myVote, oppVote, opponentName: online.getOpponentName() });

  onlineStartServerTs = state.startedAt || 0;
  if (state.status === 'playing' && online.allHere) {
    game.status = 'playing';
    game.elapsedMs = Math.max(0, online.serverNow() - onlineStartServerTs);
    game.lastResumeAt = null;
    if (!timerInterval) startTimer();
  } else if (state.status === 'finished') {
    game.status = 'finished';
    game.elapsedMs =
      state.finishedAt && state.startedAt ? Math.max(0, state.finishedAt - state.startedAt) : 0;
    game.lastResumeAt = null;
    game.winner = state.winner === online.me ? 'player' : 'bot';
  } else {
    game.status = 'idle';
    game.elapsedMs = 0;
    game.lastResumeAt = null;
  }

  if (isNewEvent) {
    online.lastProcessedSeq = evt.seq;

    if (evt.type === 'swap' && evt.seat === online.me) {
      clearSelection();
      ui.markTableFlash(evt.tIdx || [], 'flash-player');
      ui.markHandFlash(evt.hIdx || []);
      sound.swapPlayer((evt.hIdx || []).length);
      if (evt.completedNow && !evt.gameWon) {
        ui.showToast('Stos gotowy! Kliknij „Odwróć stos!”', 2600);
        sound.completeReady();
      }
    }

    if (evt.type === 'flip' || evt.gameWon) {
      const sideKey = evt.seat === online.me ? 'player' : 'bot';
      const flippedList = Array.isArray(evt.newlyFlippedIndices)
        ? evt.newlyFlippedIndices
        : [evt.pile ?? 0];
      flippedList.forEach((idx) => ui.markFlipped(sideKey, idx));

      if (sideKey === 'player') {
        sound.flipPlayer();
        clearSelection();
        ui.showToast(
          evt.autoWin
            ? 'Wszystkie 6 stosów gotowe! Wygrałeś!'
            : `Odwrócono 4× ${evt.rank}! (${game.getCompletedCount('player')}/6)`
        );
      } else {
        sound.flipBot();
        const shownRank = evt.rank || game.piles.bot[flippedList[0]]?.completedRank || '';
        ui.setBotStatus(`Odwrócono gotowy stos (4× ${shownRank})`, { forceVisible: true });
        ui.showToast(
          evt.autoWin
            ? `${online.getOpponentName()} skompletował wszystkie 6 stosów!`
            : `${online.getOpponentName()} odwrócił 4× ${shownRank}! (${game.getCompletedCount('bot')}/6)`
        );
      }

      if (evt.gameWon) {
        stopTimer();
        sound.tableSlam();
        if (sideKey === 'player') {
          sound.win();
        } else {
          sound.lose();
        }
        renderNow();
        ui.triggerVictorySlam(sideKey);
        if (endModalTimer) clearTimeout(endModalTimer);
        endModalTimer = setTimeout(() => {
          endModalTimer = null;
          ui.showEndModal({
            winner: sideKey,
            elapsedMs: game.elapsedMs,
            playerDone: game.getCompletedCount('player'),
            botDone: game.getCompletedCount('bot'),
            playerSwaps: game.stats.playerSwaps,
            bestMs: null,
            difficulty: game.difficulty,
            isOnline: true,
            opponentName: online.getOpponentName(),
          });
        }, 1950);
        return;
      }
    }
  }

  renderNow();
}

function handleGameEvent(evt) {
  if (online && online.active) return;

  if (evt.type === 'reset') {
    clearSelection();
    ui.clearAnimations();
    renderNow();
    return;
  }

  if (evt.type === 'swap') {
    if (evt.side === 'bot') {
      ui.animateBotSwap(evt.pileIndex, evt.tableIndices, evt.inCards, evt.outCards);

      const snatched = selection.table.filter((ti) => evt.tableIndices.includes(ti));
      if (snatched.length > 0) {
        selection.table = selection.table.filter((ti) => !evt.tableIndices.includes(ti));
        ui.showToast('Bot Cię uprzedził!');
        sound.snatched();
      } else {
        sound.swapBot();
      }
    } else {
      ui.markTableFlash(evt.tableIndices, 'flash-player');
      ui.markHandFlash(evt.handIndices);
      sound.swapPlayer(evt.handIndices.length);
      if (evt.completedNow && game.status === 'playing') {
        ui.showToast('Stos gotowy! Kliknij „Odwróć stos!”', 2600);
        sound.completeReady();
      }
    }
    renderNow();
    return;
  }

  if (evt.type === 'flip') {
    if (Array.isArray(evt.newlyFlippedIndices)) {
      evt.newlyFlippedIndices.forEach((idx) => ui.markFlipped(evt.side, idx));
    } else {
      ui.markFlipped(evt.side, evt.pileIndex);
    }
    if (evt.side === 'player') {
      sound.flipPlayer();
      clearSelection();
      ui.showToast(
        evt.autoWin
          ? 'Wszystkie 6 stosów gotowe! Wygrałeś!'
          : `Odwrócono 4× ${evt.rank}! (${evt.completedCount}/6)`
      );
    } else {
      sound.flipBot();
      ui.setBotStatus(`Odwrócono gotowy stos (4× ${evt.rank})`, { forceVisible: true });
      ui.showToast(
        evt.autoWin
          ? 'Bot skompletował wszystkie 6 stosów!'
          : `Bot odwrócił 4× ${evt.rank}! (${evt.completedCount}/6)`
      );
    }

    if (evt.gameWon) {
      bot.stop();
      stopTimer();
      let bestMs = loadBestTime(game.difficulty);
      sound.tableSlam();
      if (evt.side === 'player') {
        bestMs = saveBestTime(game.difficulty, game.elapsedMs);
        sound.win();
      } else {
        sound.lose();
      }
      renderNow();
      ui.triggerVictorySlam(evt.side);
      if (endModalTimer) clearTimeout(endModalTimer);
      endModalTimer = setTimeout(() => {
        endModalTimer = null;
        ui.showEndModal({
          winner: evt.side,
          elapsedMs: game.elapsedMs,
          playerDone: game.getCompletedCount('player'),
          botDone: game.getCompletedCount('bot'),
          playerSwaps: game.stats.playerSwaps,
          bestMs,
          difficulty: game.difficulty,
          isOnline: false,
        });
      }, 1950);
      return;
    }

    renderNow();
    return;
  }

  renderNow();
}

async function handlePileClick(pileIndex) {
  if (online.active) {
    if (!online.allHere || game.status !== 'playing') {
      ui.showToast('Poczekaj na dołączenie drugiego gracza!');
      return;
    }
    const active = game.getActivePile('player');
    if (active && active.index === pileIndex) {
      if (isPileComplete(active.cards)) {
        await online.flipActivePile();
      } else {
        clearSelection();
        sound.putdown();
        await online.putDownPile();
      }
      return;
    }
    if (active && isPileComplete(active.cards)) {
      await online.flipActivePile();
    }
    clearSelection();
    const res = await online.pickUpPile(pileIndex);
    if (res.ok && !res.autoWin) {
      sound.pickup();
      const picked = game.getActivePile('player');
      if (picked && isPileComplete(picked.cards)) {
        sound.completeReady();
        ui.showToast('Masz gotowy stos! Odwróć go!', 2400);
      }
    }
    return;
  }

  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');

  if (active && active.index === pileIndex) {
    if (isPileComplete(active.cards)) {
      game.flipActivePile('player');
    } else {
      clearSelection();
      game.putDownPile('player');
      sound.putdown();
    }
    return;
  }

  if (active && isPileComplete(active.cards)) {
    game.flipActivePile('player');
  }

  clearSelection();
  const res = game.pickUpPile('player', pileIndex);
  if (res.ok && !res.gameWon) {
    sound.pickup();
    const picked = game.getActivePile('player');
    if (picked && isPileComplete(picked.cards)) {
      sound.completeReady();
      ui.showToast('Masz gotowy stos! Odwróć go!', 2400);
    }
  }
}

function handleHandCardClick(cardIndex) {
  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');
  if (!active) return;

  if (isPileComplete(active.cards)) {
    if (online.active) online.flipActivePile();
    else game.flipActivePile('player');
    return;
  }

  const pos = selection.hand.indexOf(cardIndex);
  if (pos === -1) {
    selection.hand.push(cardIndex);
  } else {
    selection.hand.splice(pos, 1);
  }
  sound.select();
  renderNow();
}

function handleTableCardClick(cardIndex) {
  if (online.active && !online.allHere) {
    ui.showToast('Poczekaj na dołączenie drugiego gracza!');
    return;
  }
  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');
  if (!active) {
    ui.showToast('Najpierw podnieś stos (1–6)!');
    return;
  }
  if (isPileComplete(active.cards)) {
    ui.showToast('Najpierw odwróć gotowy stos!');
    return;
  }

  const pos = selection.table.indexOf(cardIndex);
  if (pos === -1) {
    selection.table.push(cardIndex);
  } else {
    selection.table.splice(pos, 1);
  }
  sound.select();
  renderNow();
}

function handleTableCardDblClick(cardIndex) {
  if (game.status !== 'playing') return;
  if (selection.hand.length === 1) {
    handleDirectSwap(selection.hand[0], cardIndex);
  }
}

async function handleDirectSwap(handIndex, tableIndex) {
  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');
  if (!active || isPileComplete(active.cards)) return;

  if (online.active) {
    const expectedId = game.table[tableIndex]?.id;
    const res = await online.swapCards([handIndex], [tableIndex], [expectedId]);
    if (!res.ok && res.reason === 'snatched') {
      selection.table = selection.table.filter((ti) => ti !== tableIndex);
      ui.showToast(`${online.getOpponentName()} Cię uprzedził!`);
      sound.snatched();
      renderNow();
    }
    return;
  }

  const res = game.swapCards('player', [handIndex], [tableIndex]);
  if (res.ok) {
    clearSelection();
    renderNow();
  }
}

async function executeSelectedSwap() {
  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');
  if (!active) return;

  if (isPileComplete(active.cards)) {
    if (online.active) await online.flipActivePile();
    else game.flipActivePile('player');
    return;
  }

  if (selection.hand.length === 0 || selection.hand.length !== selection.table.length) {
    return;
  }

  if (online.active) {
    const hCopy = selection.hand.slice();
    const tCopy = selection.table.slice();
    const expectedIds = tCopy.map((ti) => game.table[ti]?.id);
    const res = await online.swapCards(hCopy, tCopy, expectedIds);
    if (!res.ok && res.reason === 'snatched') {
      selection.table = [];
      ui.showToast(`${online.getOpponentName()} Cię uprzedził!`);
      sound.snatched();
      renderNow();
    }
    return;
  }

  const res = game.swapCards('player', selection.hand.slice(), selection.table.slice());
  if (res.ok) {
    clearSelection();
    renderNow();
  }
}

function startTimer() {
  stopTimer();
  timerInterval = setInterval(() => {
    if (game.status === 'playing') {
      ui.updateTimer(getCurrentElapsedMs());
    }
  }, 200);
}

function stopTimer() {
  if (timerInterval !== null) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  if (endModalTimer !== null) {
    clearTimeout(endModalTimer);
    endModalTimer = null;
  }
}

async function startNewBotGame(difficulty = selectedDifficulty) {
  if (online.active || online.searching) {
    await online.leaveRoom();
  }
  selectedDifficulty = difficulty;
  bot.stop();
  bot.reset();
  clearSelection();
  game.reset(difficulty, true);
  ui.hideStartModal();
  ui.hideEndModal();
  ui.hideRulesModal();
  ui.setBotStatus(
    hideBotMoves ? 'Tylko gotowe stosy' : 'Start! Rozgląda się po stosach...',
    { forceVisible: true }
  );
  ui.showToast('Start! Kliknij stos 1–6', 1800);
  sound.ensureContext();
  bot.start();
  startTimer();
  renderNow();
}

async function openStartScreen(panel = 'mode') {
  if (online.active || online.searching) {
    await online.leaveRoom();
  }
  bot.stop();
  stopTimer();
  clearSelection();
  game.reset(selectedDifficulty, false);
  const diffCfg = BOT_CONFIGS[selectedDifficulty] || BOT_CONFIGS.medium;
  ui.updateBestTimeDisplay(loadBestTime(selectedDifficulty), diffCfg.label);
  ui.showStartModal(panel);
  renderNow();
}

// Sync nickname inputs across start overlay & online lobby
const startNickInput = document.getElementById('start-nick-input');
const lobbyNickInput = document.getElementById('lobby-nick-input');
const initialNick = loadSavedNickname();
if (startNickInput) startNickInput.value = initialNick;
if (lobbyNickInput) lobbyNickInput.value = initialNick;

function syncNicknameInputs(rawVal, sourceEl) {
  const cleaned = online.setNickname(rawVal);
  if (startNickInput && sourceEl !== startNickInput) startNickInput.value = cleaned;
  if (lobbyNickInput && sourceEl !== lobbyNickInput) lobbyNickInput.value = cleaned;
}

startNickInput?.addEventListener('input', (e) => syncNicknameInputs(e.target.value, startNickInput));
lobbyNickInput?.addEventListener('input', (e) => syncNicknameInputs(e.target.value, lobbyNickInput));

// Start & Online Lobby listeners
// Mode menu: first choose bot vs real person, then the dedicated screen
document.getElementById('btn-mode-bot').addEventListener('click', () => {
  syncNicknameInputs(startNickInput?.value || '', null);
  sound.ensureContext();
  ui.showStartPanel('bot');
});

document.getElementById('btn-bot-back').addEventListener('click', () => {
  ui.showStartPanel('mode');
});

document.getElementById('btn-play').addEventListener('click', () => {
  syncNicknameInputs(startNickInput?.value || '', null);
  startNewBotGame(selectedDifficulty);
});

document.getElementById('btn-mode-online').addEventListener('click', () => {
  syncNicknameInputs(startNickInput?.value || '', null);
  bot.stop();
  stopTimer();
  sound.ensureContext();
  online.openLobby();
});

document.getElementById('lobby-quick').addEventListener('click', () => {
  syncNicknameInputs(lobbyNickInput?.value || '', null);
  sound.ensureContext();
  online.findMatch();
});

document.getElementById('lobby-create').addEventListener('click', () => {
  syncNicknameInputs(lobbyNickInput?.value || '', null);
  sound.ensureContext();
  online.createPrivateRoom();
});

document.getElementById('lobby-join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  syncNicknameInputs(lobbyNickInput?.value || '', null);
  sound.ensureContext();
  const codeEl = document.getElementById('lobby-code-input');
  online.joinPrivateRoom(codeEl?.value || '');
});

document.getElementById('lobby-cancel').addEventListener('click', () => {
  online.cancelSearch();
});

document.getElementById('lobby-back').addEventListener('click', () => {
  openStartScreen();
});

document.getElementById('btn-leave-online').addEventListener('click', async () => {
  stopTimer();
  ui.clearAnimations();
  await online.leaveRoom();
  online.openLobby('Opuszczono pokój.');
});

document.getElementById('btn-save-firebase').addEventListener('click', () => {
  const input = document.getElementById('firebase-config-input');
  const parsed = parseFlexibleFirebaseConfig(input?.value || '');
  if (!parsed || !saveFirebaseConfigOverride(parsed)) {
    ui.updateLobbyState({
      open: true,
      searching: false,
      needsConfig: true,
      status:
        'Niepoprawny format firebaseConfig. Upewnij się, że zawiera pola apiKey, databaseURL oraz projectId.',
    });
    return;
  }
  online.openLobby('Konfiguracja Firebase zapisana! Wybierz tryb gry online.');
});

async function voteOnlineRematch() {
  const res = await online.requestRematch();
  if (res.ok && !res.started && online.allHere) {
    ui.showToast(`Wysłano propozycję — czekam na zgodę: ${online.getOpponentName()}`, 2600);
  }
}

document.getElementById('btn-play-again').addEventListener('click', () => {
  if (online.active) {
    voteOnlineRematch();
  } else {
    startNewBotGame(selectedDifficulty);
  }
});

document.getElementById('btn-change-diff').addEventListener('click', async () => {
  if (online.active) {
    stopTimer();
    ui.hideEndModal();
    await online.leaveRoom();
    online.openLobby();
  } else {
    openStartScreen();
  }
});

document.getElementById('btn-restart').addEventListener('click', () => {
  if (online.active) {
    voteOnlineRematch();
  } else {
    startNewBotGame(selectedDifficulty);
  }
});

document.getElementById('btn-swap').addEventListener('click', () => {
  executeSelectedSwap();
});

document.getElementById('btn-clear').addEventListener('click', () => {
  clearSelection();
  renderNow();
});

document.getElementById('btn-flip').addEventListener('click', () => {
  if (game.status !== 'playing') return;
  if (online.active) online.flipActivePile();
  else game.flipActivePile('player');
});

document.getElementById('btn-putdown').addEventListener('click', () => {
  if (game.status !== 'playing') return;
  clearSelection();
  sound.putdown();
  if (online.active) online.putDownPile();
  else game.putDownPile('player');
});

document.getElementById('btn-sound').addEventListener('click', () => {
  const on = sound.toggle();
  ui.updateSoundIcon(on);
  if (on) sound.select();
});

document.getElementById('btn-view-toggle').addEventListener('click', () => {
  handView = handView === 'fan' ? 'flat' : 'fan';
  saveHandView(handView);
  ui.updateViewMode(handView);
  sound.select();
});

document.getElementById('btn-bot-moves').addEventListener('click', () => {
  hideBotMoves = !hideBotMoves;
  saveHideBotMoves(hideBotMoves);
  ui.setHideBotMoves(hideBotMoves);
  sound.select();
  renderNow();
});

function openRules() {
  if (!online.active && game.status === 'playing') {
    game.pause();
  }
  ui.showRulesModal();
}

function closeRules() {
  ui.hideRulesModal();
  if (!online.active && game.status === 'paused') {
    game.resume();
    bot.scheduleNext(450);
  }
}

document.getElementById('btn-rules').addEventListener('click', openRules);
document.getElementById('btn-close-rules').addEventListener('click', closeRules);
document.getElementById('btn-resume-rules').addEventListener('click', closeRules);

window.addEventListener('beforeunload', () => {
  if (online && (online.active || online.searching)) {
    online.leaveRoom();
  }
});

// Difficulty selector on start overlay
document.querySelectorAll('#start-difficulty-grid .diff-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const diff = btn.dataset.diff;
    if (!diff) return;
    selectedDifficulty = diff;
    document
      .querySelectorAll('#start-difficulty-grid .diff-btn')
      .forEach((b) => b.classList.toggle('selected', b === btn));
    const diffCfg = BOT_CONFIGS[diff] || BOT_CONFIGS.medium;
    ui.updateBestTimeDisplay(loadBestTime(diff), diffCfg.label);
  });
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const rulesOpen = !document.getElementById('rules-overlay').classList.contains('hidden');
  if (e.key === 'Escape' && rulesOpen) {
    closeRules();
    return;
  }

  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  // Online chat: Enter opens it (also on the rematch screen), Escape closes it
  if (online.active && chat.available) {
    if (e.key === 'Enter') {
      e.preventDefault();
      chat.open();
      return;
    }
    if (e.key === 'Escape' && chat.isOpen()) {
      e.preventDefault();
      chat.close();
      return;
    }
  }

  if (game.status !== 'playing') return;

  if (e.key >= '1' && e.key <= '6') {
    e.preventDefault();
    handlePileClick(Number(e.key) - 1);
    return;
  }

  if (e.key === ' ' || e.key === 'Enter') {
    const active = game.getActivePile('player');
    if (active && isPileComplete(active.cards)) {
      e.preventDefault();
      if (online.active) online.flipActivePile();
      else game.flipActivePile('player');
    } else if (selection.hand.length > 0 && selection.hand.length === selection.table.length) {
      e.preventDefault();
      executeSelectedSwap();
    }
    return;
  }

  if (e.key.toLowerCase() === 'f') {
    const active = game.getActivePile('player');
    if (active && isPileComplete(active.cards)) {
      e.preventDefault();
      if (online.active) online.flipActivePile();
      else game.flipActivePile('player');
    }
    return;
  }

  if (e.key === 'Escape') {
    if (selection.hand.length > 0 || selection.table.length > 0) {
      clearSelection();
      renderNow();
    } else if (game.getActivePile('player')) {
      sound.putdown();
      if (online.active) online.putDownPile();
      else game.putDownPile('player');
    }
  }
});

// Initial view
ui.setHideBotMoves(hideBotMoves);
ui.updateViewMode(handView);
ui.updateSoundIcon(sound.enabled);
ui.updateBestTimeDisplay(
  loadBestTime(selectedDifficulty),
  BOT_CONFIGS[selectedDifficulty].label
);
renderNow();
