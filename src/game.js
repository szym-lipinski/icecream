export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export const SUITS = [
  { id: 'hearts', symbol: '♥', color: 'red', label: 'kier' },
  { id: 'diamonds', symbol: '♦', color: 'red', label: 'karo' },
  { id: 'clubs', symbol: '♣', color: 'dark', label: 'trefl' },
  { id: 'spades', symbol: '♠', color: 'dark', label: 'pik' },
];

export const PILES_PER_PLAYER = 6;
export const CARDS_PER_PILE = 4;
export const TABLE_SIZE = 4;

export function createDeck() {
  const deck = [];
  let id = 0;
  for (let r = 0; r < RANKS.length; r++) {
    const rank = RANKS[r];
    for (const suit of SUITS) {
      deck.push({
        id: id++,
        rank,
        suit: suit.id,
        symbol: suit.symbol,
        color: suit.color,
        suitLabel: suit.label,
        value: r + 1,
      });
    }
  }
  return deck;
}

export function shuffle(items, rng = Math.random) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function isPileComplete(cards) {
  if (!Array.isArray(cards) || cards.length !== CARDS_PER_PILE) return false;
  const firstRank = cards[0].rank;
  return cards.every((card) => card && card.rank === firstRank);
}

export function countRanks(cards) {
  const counts = new Map();
  for (const card of cards) {
    if (!card) continue;
    counts.set(card.rank, (counts.get(card.rank) || 0) + 1);
  }
  return counts;
}

export class IcecreamGame {
  constructor(options = {}) {
    this.rng = options.rng || Math.random;
    this.difficulty = options.difficulty || 'medium';
    this.onChange = options.onChange || (() => {});
    this.reset(this.difficulty, false);
  }

  reset(difficulty = this.difficulty, startImmediately = false) {
    this.difficulty = difficulty;
    const deck = shuffle(createDeck(), this.rng);
    let cursor = 0;

    const dealPlayerPiles = () => {
      const piles = [];
      for (let i = 0; i < PILES_PER_PLAYER; i++) {
        const cards = deck.slice(cursor, cursor + CARDS_PER_PILE);
        cursor += CARDS_PER_PILE;
        piles.push({
          index: i,
          cards,
          flipped: false,
          completedRank: null,
          flippedAt: null,
        });
      }
      return piles;
    };

    this.piles = {
      player: dealPlayerPiles(),
      bot: dealPlayerPiles(),
    };

    this.table = deck.slice(cursor, cursor + TABLE_SIZE);
    this.tableSlotVersions = [0, 0, 0, 0];
    this.lastTableSwapper = [null, null, null, null];
    this.lastPlayerSwapAt = 0;

    this.activePileIndex = {
      player: null,
      bot: null,
    };

    this.status = startImmediately ? 'playing' : 'idle';
    this.winner = null;
    this.elapsedMs = 0;
    this.lastResumeAt = startImmediately ? Date.now() : null;
    this.pauseStartedAt = null;
    this.stats = {
      playerSwaps: 0,
      playerCardsSwapped: 0,
      botSwaps: 0,
      botCardsSwapped: 0,
    };

    this.assertIntegrity();
    this.onChange({ type: 'reset' });
  }

  start() {
    if (this.status === 'playing') return;
    if (this.status === 'finished') {
      this.reset(this.difficulty, true);
      return;
    }
    this.status = 'playing';
    this.lastResumeAt = Date.now();
    this.pauseStartedAt = null;
    this.onChange({ type: 'start' });
  }

  pause() {
    if (this.status !== 'playing') return;
    this.elapsedMs += Date.now() - this.lastResumeAt;
    this.lastResumeAt = null;
    this.pauseStartedAt = Date.now();
    this.status = 'paused';
    this.onChange({ type: 'pause' });
  }

  resume() {
    if (this.status !== 'paused') return;
    this.status = 'playing';
    this.lastResumeAt = Date.now();
    this.pauseStartedAt = null;
    this.onChange({ type: 'resume' });
  }

  getElapsedMs() {
    if (this.status === 'playing' && this.lastResumeAt !== null) {
      return this.elapsedMs + (Date.now() - this.lastResumeAt);
    }
    return this.elapsedMs;
  }

  getPile(side, index) {
    if (index === null || index === undefined) return null;
    return this.piles[side]?.[index] || null;
  }

  getActivePile(side) {
    const idx = this.activePileIndex[side];
    return idx === null ? null : this.piles[side][idx];
  }

  getCompletedCount(side) {
    return this.piles[side].filter((p) => p.flipped).length;
  }

  areAllPilesComplete(side) {
    return this.piles[side].every((p) => isPileComplete(p.cards));
  }

  completeAutoWin(side) {
    if (this.status !== 'playing' || !this.areAllPilesComplete(side)) {
      return null;
    }

    const newlyFlipped = [];
    const now = Date.now();
    for (const pile of this.piles[side]) {
      if (!pile.flipped) {
        pile.flipped = true;
        pile.completedRank = pile.cards[0].rank;
        pile.flippedAt = now;
        newlyFlipped.push({ index: pile.index, rank: pile.completedRank });
      }
    }

    this.activePileIndex[side] = null;
    this.elapsedMs = this.getElapsedMs();
    this.lastResumeAt = null;
    this.status = 'finished';
    this.winner = side;

    const lastFlip = newlyFlipped[newlyFlipped.length - 1] || null;
    const event = {
      type: 'flip',
      side,
      pileIndex: lastFlip ? lastFlip.index : 0,
      rank: lastFlip ? lastFlip.rank : '',
      newlyFlippedIndices: newlyFlipped.map((f) => f.index),
      completedCount: PILES_PER_PLAYER,
      gameWon: true,
      autoWin: true,
    };
    this.onChange(event);
    return event;
  }

  getFlippedRanks() {
    const set = new Set();
    for (const side of ['player', 'bot']) {
      for (const pile of this.piles[side]) {
        if (pile.flipped && pile.completedRank) {
          set.add(pile.completedRank);
        }
      }
    }
    return set;
  }

  pickUpPile(side, pileIndex) {
    if (this.status !== 'playing') {
      return { ok: false, reason: 'not-playing' };
    }
    const pile = this.getPile(side, pileIndex);
    if (!pile) return { ok: false, reason: 'invalid-pile' };
    if (pile.flipped) return { ok: false, reason: 'already-flipped' };

    if (this.activePileIndex[side] === pileIndex) {
      return { ok: true, alreadyActive: true, pileIndex };
    }

    this.activePileIndex[side] = pileIndex;
    this.onChange({ type: 'pickup', side, pileIndex });

    const autoWinEvent = this.completeAutoWin(side);
    if (autoWinEvent) {
      return { ok: true, pileIndex, gameWon: true, autoWin: true };
    }
    return { ok: true, pileIndex };
  }

  putDownPile(side) {
    if (this.status !== 'playing') {
      return { ok: false, reason: 'not-playing' };
    }
    const prev = this.activePileIndex[side];
    if (prev === null) return { ok: true, pileIndex: null };
    this.activePileIndex[side] = null;
    this.onChange({ type: 'putdown', side, pileIndex: prev });
    return { ok: true, pileIndex: prev };
  }

  swapCards(side, handIndices, tableIndices) {
    if (this.status !== 'playing') {
      return { ok: false, reason: 'not-playing' };
    }
    const pile = this.getActivePile(side);
    if (!pile) {
      return { ok: false, reason: 'no-active-pile' };
    }
    if (pile.flipped) {
      return { ok: false, reason: 'pile-flipped' };
    }

    if (
      !Array.isArray(handIndices) ||
      !Array.isArray(tableIndices) ||
      handIndices.length === 0 ||
      handIndices.length > CARDS_PER_PILE ||
      handIndices.length !== tableIndices.length
    ) {
      return { ok: false, reason: 'count-mismatch' };
    }

    const hSet = new Set(handIndices);
    const tSet = new Set(tableIndices);
    if (hSet.size !== handIndices.length || tSet.size !== tableIndices.length) {
      return { ok: false, reason: 'duplicate-index' };
    }

    for (const hi of handIndices) {
      if (!Number.isInteger(hi) || hi < 0 || hi >= CARDS_PER_PILE) {
        return { ok: false, reason: 'invalid-hand-index' };
      }
    }
    for (const ti of tableIndices) {
      if (!Number.isInteger(ti) || ti < 0 || ti >= TABLE_SIZE) {
        return { ok: false, reason: 'invalid-table-index' };
      }
    }

    const outCards = [];
    const inCards = [];

    for (let i = 0; i < handIndices.length; i++) {
      const hi = handIndices[i];
      const ti = tableIndices[i];
      const fromHand = pile.cards[hi];
      const fromTable = this.table[ti];

      pile.cards[hi] = fromTable;
      this.table[ti] = fromHand;
      this.tableSlotVersions[ti] += 1;
      this.lastTableSwapper[ti] = side;

      outCards.push(fromHand);
      inCards.push(fromTable);
    }

    if (side === 'player') {
      this.stats.playerSwaps += 1;
      this.stats.playerCardsSwapped += handIndices.length;
      this.lastPlayerSwapAt = Date.now();
    } else {
      this.stats.botSwaps += 1;
      this.stats.botCardsSwapped += handIndices.length;
    }

    const completedNow = isPileComplete(pile.cards);

    const event = {
      type: 'swap',
      side,
      pileIndex: pile.index,
      handIndices: handIndices.slice(),
      tableIndices: tableIndices.slice(),
      outCards,
      inCards,
      completedNow,
    };
    this.onChange(event);

    let autoWinEvent = null;
    if (completedNow) {
      autoWinEvent = this.completeAutoWin(side);
    }

    return { ok: true, ...event, gameWon: Boolean(autoWinEvent), autoWin: Boolean(autoWinEvent) };
  }

  flipActivePile(side) {
    if (this.status !== 'playing') {
      return { ok: false, reason: 'not-playing' };
    }
    const pile = this.getActivePile(side);
    if (!pile) return { ok: false, reason: 'no-active-pile' };
    if (pile.flipped) return { ok: false, reason: 'already-flipped' };
    if (!isPileComplete(pile.cards)) {
      return { ok: false, reason: 'not-complete' };
    }

    pile.flipped = true;
    pile.completedRank = pile.cards[0].rank;
    pile.flippedAt = Date.now();
    this.activePileIndex[side] = null;

    const completedCount = this.getCompletedCount(side);
    let gameWon = false;

    if (completedCount === PILES_PER_PLAYER) {
      this.elapsedMs = this.getElapsedMs();
      this.lastResumeAt = null;
      this.status = 'finished';
      this.winner = side;
      gameWon = true;
    }

    const event = {
      type: 'flip',
      side,
      pileIndex: pile.index,
      rank: pile.completedRank,
      completedCount,
      gameWon,
    };
    this.onChange(event);

    if (!gameWon && this.areAllPilesComplete(side)) {
      const autoWinEvent = this.completeAutoWin(side);
      if (autoWinEvent) {
        return { ok: true, ...event, gameWon: true, autoWin: true };
      }
    }

    return { ok: true, ...event };
  }

  assertIntegrity() {
    const seen = new Set();
    const checkCard = (card) => {
      if (!card || seen.has(card.id)) {
        throw new Error(`Deck integrity error: duplicate or missing card ${card?.id}`);
      }
      seen.add(card.id);
    };

    for (const side of ['player', 'bot']) {
      if (this.piles[side].length !== PILES_PER_PLAYER) {
        throw new Error(`Deck integrity error: ${side} pile count mismatch`);
      }
      for (const pile of this.piles[side]) {
        if (pile.cards.length !== CARDS_PER_PILE) {
          throw new Error(`Deck integrity error: ${side} pile ${pile.index} card count mismatch`);
        }
        pile.cards.forEach(checkCard);
      }
    }

    if (this.table.length !== TABLE_SIZE) {
      throw new Error('Deck integrity error: table size mismatch');
    }
    this.table.forEach(checkCard);

    if (seen.size !== 52) {
      throw new Error(`Deck integrity error: expected 52 cards, found ${seen.size}`);
    }
  }
}
