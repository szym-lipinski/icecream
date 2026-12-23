import { sound } from './audio.js';
import { BOT_CONFIGS, IcecreamBot } from './bot.js';
import { IcecreamGame, isPileComplete } from './game.js';
import { GameUI } from './ui.js';

const BEST_TIME_KEY = (diff) => `icecream_best_ms_${diff}`;
const HAND_VIEW_KEY = 'icecream_hand_view';
const BOT_MOVES_KEY = 'icecream_bot_moves';

function loadHideBotMoves() {
  try {
    // Default is true (hidden bot moves — only completed flipped stacks are shown)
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

const selection = {
  hand: [],
  table: [],
};

let selectedDifficulty = 'medium';
let handView = loadHandView();
let hideBotMoves = loadHideBotMoves();
let timerInterval = null;
let endModalTimer = null;
let game = null;
let bot = null;

function clearSelection() {
  selection.hand = [];
  selection.table = [];
}

function renderNow() {
  if (!game) return;
  ui.render(game, selection);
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

function handleGameEvent(evt) {
  if (evt.type === 'reset') {
    clearSelection();
    ui.clearAnimations();
    renderNow();
    return;
  }

  if (evt.type === 'swap') {
    if (evt.side === 'bot') {
      const snatched = selection.table.filter((ti) => evt.tableIndices.includes(ti));
      if (snatched.length > 0) {
        selection.table = selection.table.filter((ti) => !evt.tableIndices.includes(ti));
      }

      if (!hideBotMoves) {
        // Trigger flying card animation BEFORE re-rendering so pre-swap DOM positions are intact
        ui.animateBotSwap(evt.pileIndex, evt.tableIndices, evt.inCards, evt.outCards);
        if (snatched.length > 0) {
          ui.showToast('Bot Cię uprzedził!');
          sound.snatched();
        } else {
          sound.swapBot();
        }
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
        });
      }, 1950);
      return;
    }

    renderNow();
    return;
  }

  renderNow();
}

function handlePileClick(pileIndex) {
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

  // Seamless speed play: if holding a completed pile, flip it automatically before picking up another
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
    game.flipActivePile('player');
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

function handleDirectSwap(handIndex, tableIndex) {
  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');
  if (!active || isPileComplete(active.cards)) return;

  const res = game.swapCards('player', [handIndex], [tableIndex]);
  if (res.ok) {
    clearSelection();
    renderNow();
  }
}

function executeSelectedSwap() {
  if (game.status !== 'playing') return;
  const active = game.getActivePile('player');
  if (!active) return;

  if (isPileComplete(active.cards)) {
    game.flipActivePile('player');
    return;
  }

  if (selection.hand.length === 0 || selection.hand.length !== selection.table.length) {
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
      ui.updateTimer(game.getElapsedMs());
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

function startNewGame(difficulty = selectedDifficulty) {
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

function openStartScreen() {
  bot.stop();
  stopTimer();
  clearSelection();
  game.reset(selectedDifficulty, false);
  const diffCfg = BOT_CONFIGS[selectedDifficulty] || BOT_CONFIGS.medium;
  ui.updateBestTimeDisplay(loadBestTime(selectedDifficulty), diffCfg.label);
  ui.showStartModal();
  renderNow();
}

// Button listeners
document.getElementById('btn-play').addEventListener('click', () => {
  startNewGame(selectedDifficulty);
});

document.getElementById('btn-play-again').addEventListener('click', () => {
  startNewGame(selectedDifficulty);
});

document.getElementById('btn-change-diff').addEventListener('click', () => {
  openStartScreen();
});

document.getElementById('btn-restart').addEventListener('click', () => {
  if (game.status === 'idle') {
    startNewGame(selectedDifficulty);
  } else {
    startNewGame(selectedDifficulty);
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
  game.flipActivePile('player');
});

document.getElementById('btn-putdown').addEventListener('click', () => {
  if (game.status !== 'playing') return;
  clearSelection();
  game.putDownPile('player');
  sound.putdown();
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
  if (game.status === 'playing') {
    game.pause();
  }
  ui.showRulesModal();
}

function closeRules() {
  ui.hideRulesModal();
  if (game.status === 'paused') {
    game.resume();
    bot.scheduleNext(450);
  }
}

document.getElementById('btn-rules').addEventListener('click', openRules);
document.getElementById('btn-close-rules').addEventListener('click', closeRules);
document.getElementById('btn-resume-rules').addEventListener('click', closeRules);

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
      game.flipActivePile('player');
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
      game.flipActivePile('player');
    }
    return;
  }

  if (e.key === 'Escape') {
    if (selection.hand.length > 0 || selection.table.length > 0) {
      clearSelection();
      renderNow();
    } else if (game.getActivePile('player')) {
      game.putDownPile('player');
      sound.putdown();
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
