import { countRanks, isPileComplete, PILES_PER_PLAYER, shuffle } from './game.js';

export const BOT_CONFIGS = {
  easy: {
    id: 'easy',
    label: 'Łatwy',
    subtitle: 'Spokojny',
    pickDelayMs: [980, 1550],
    thinkDelayMs: [1650, 2500],
    flipDelayMs: [920, 1380],
    putDownDelayMs: [780, 1220],
    churnWaitMs: [2250, 3350],
    winningSwapDelayMs: [1500, 2200],
    playerGraceMs: 620,
    memoryChance: 0.62,
    maxSwap: 1,
    avoidsFlippedRanks: false,
    missBestChance: 0.22,
    switchPileChance: 0.68,
    churnChance: 0.38,
  },
  medium: {
    id: 'medium',
    label: 'Średni',
    subtitle: 'Klasyczny',
    pickDelayMs: [660, 1050],
    thinkDelayMs: [1120, 1750],
    flipDelayMs: [660, 1020],
    putDownDelayMs: [540, 860],
    churnWaitMs: [1700, 2550],
    winningSwapDelayMs: [1250, 1850],
    playerGraceMs: 440,
    memoryChance: 0.9,
    maxSwap: 2,
    avoidsFlippedRanks: true,
    missBestChance: 0.07,
    switchPileChance: 0.8,
    churnChance: 0.48,
  },
  hard: {
    id: 'hard',
    label: 'Trudny',
    subtitle: 'Szybki',
    pickDelayMs: [420, 680],
    thinkDelayMs: [720, 1150],
    flipDelayMs: [430, 680],
    putDownDelayMs: [350, 560],
    churnWaitMs: [1180, 1820],
    winningSwapDelayMs: [1050, 1600],
    playerGraceMs: 280,
    memoryChance: 1.0,
    maxSwap: 2,
    avoidsFlippedRanks: true,
    missBestChance: 0.0,
    switchPileChance: 0.92,
    churnChance: 0.58,
  },
};

function randBetween(min, max, rng) {
  return min + rng() * (max - min);
}

export class IcecreamBot {
  constructor(game, options = {}) {
    this.game = game;
    this.side = options.side || 'bot';
    this.rng = options.rng || Math.random;
    this.onStatus = options.onStatus || (() => {});
    this.timerId = null;
    this.running = false;
    this.reset();
  }

  getConfig() {
    return BOT_CONFIGS[this.game.difficulty] || BOT_CONFIGS.medium;
  }

  reset() {
    this.stop();
    // memory[pileIndex] = array of remembered rank strings or null
    this.memory = Array(PILES_PER_PLAYER).fill(null);
    this.stagnation = 0;
    this.consecutiveNoMatchPicks = 0;
    this.recentChurnPiles = [];
    this.pendingWinningSwapArmed = false;
    this.pendingWinningPickArmed = false;
    this.lastActionAt = 0;
    this.lastMessage = 'Gotowy do gry';
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(randBetween(600, 1050, this.rng));
  }

  stop() {
    this.running = false;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  scheduleNext(delayMs) {
    if (!this.running) return;
    if (this.timerId !== null) clearTimeout(this.timerId);
    this.timerId = setTimeout(() => {
      this.timerId = null;
      if (!this.running) return;
      if (this.game.status !== 'playing') {
        if (this.game.status === 'paused') {
          this.scheduleNext(250);
        }
        return;
      }

      const cfg = this.getConfig();
      const sincePlayerSwap = Date.now() - (this.game.lastPlayerSwapAt || 0);
      if (this.side === 'bot' && this.game.lastPlayerSwapAt > 0 && sincePlayerSwap < cfg.playerGraceMs) {
        this.scheduleNext(cfg.playerGraceMs - sincePlayerSwap + 120);
        return;
      }

      const nextDelay = this.step();
      if (this.game.status === 'playing' && this.running) {
        this.scheduleNext(nextDelay);
      }
    }, Math.max(120, Math.round(delayMs)));
  }

  rememberPile(pileIndex, cards) {
    const cfg = this.getConfig();
    if (this.rng() <= cfg.memoryChance) {
      this.memory[pileIndex] = cards.map((c) => c.rank);
    }
  }

  getOtherPileClaims(excludeIndex, flippedRanks) {
    const claims = new Map();
    for (let i = 0; i < PILES_PER_PLAYER; i++) {
      if (i === excludeIndex) continue;
      const pile = this.game.piles[this.side][i];
      if (pile.flipped) continue;
      const memRanks = this.memory[i];
      if (!memRanks) continue;
      const counts = new Map();
      for (const r of memRanks) {
        if (flippedRanks.has(r)) continue;
        counts.set(r, (counts.get(r) || 0) + 1);
      }
      let bestRank = null;
      let bestCount = 0;
      for (const [r, c] of counts.entries()) {
        if (c > bestCount) {
          bestCount = c;
          bestRank = r;
        }
      }
      if (bestRank && bestCount >= 2) {
        const prev = claims.get(bestRank) || 0;
        if (bestCount > prev) claims.set(bestRank, bestCount);
      }
    }
    return claims;
  }

  evaluateRanks(handCards, tableCards, pileIndex, flippedRanks, cfg) {
    const handCounts = countRanks(handCards);
    const tableCounts = countRanks(tableCards);
    const otherClaims = this.getOtherPileClaims(pileIndex, flippedRanks);

    const candidateRanks = new Set([...handCounts.keys(), ...tableCounts.keys()]);
    const scored = [];

    for (const rank of candidateRanks) {
      const isFlipped = flippedRanks.has(rank);
      if (isFlipped && cfg.avoidsFlippedRanks) continue;

      const inHand = handCounts.get(rank) || 0;
      const inTable = tableCounts.get(rank) || 0;
      const total = Math.min(4, inHand + inTable);
      const claimStrength = otherClaims.get(rank) || 0;

      let score = 0;
      if (total === 4) score += 1000;
      score += total * 35;
      score += inHand * 14;
      if (inTable > 0 && inHand > 0) score += 18;
      if (inTable > 0 && inHand === 0) score += inTable * 6;
      if (isFlipped) score -= 500;
      if (claimStrength >= inHand && total < 4) {
        score -= claimStrength * 16;
      }
      score += this.rng() * 3;

      scored.push({ rank, inHand, inTable, total, score, isFlipped });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored;
  }

  chooseNextPileToPick(flippedRanks, cfg) {
    const tableCounts = countRanks(this.game.table);
    const tableIsFourOfAKind = isPileComplete(this.game.table);
    let tableTripleRank = null;
    for (const [r, c] of tableCounts.entries()) {
      if (c === 3 && !flippedRanks.has(r)) {
        tableTripleRank = r;
        break;
      }
    }

    const unflipped = this.game.piles[this.side].filter((p) => !p.flipped);
    if (unflipped.length === 0) return null;

    let bestPile = null;
    let bestScore = -Infinity;

    for (const pile of unflipped) {
      const memRanks = this.memory[pile.index];
      let score = 0;

      if (tableIsFourOfAKind) {
        // Any unflipped stack can take all 4 table cards; prefer sacrificing weaker stacks first
        if (!memRanks) {
          score = 500 + this.rng() * 20;
        } else {
          const memCounts = new Map();
          let maxGroup = 0;
          for (const r of memRanks) {
            const next = (memCounts.get(r) || 0) + 1;
            memCounts.set(r, next);
            if (next > maxGroup) maxGroup = next;
          }
          score = maxGroup === 4 ? 1200 : 600 - maxGroup * 40 + this.rng() * 10;
        }
      } else if (!memRanks) {
        // Explore unknown stacks eagerly, especially when 3-of-a-kind sits on the table
        score = (tableTripleRank ? 95 : 50) + this.rng() * 20;
      } else {
        const memCounts = new Map();
        for (const r of memRanks) {
          memCounts.set(r, (memCounts.get(r) || 0) + 1);
        }

        let pileBest = -10;
        const allRanks = new Set([...memCounts.keys(), ...tableCounts.keys()]);
        for (const r of allRanks) {
          if (cfg.avoidsFlippedRanks && flippedRanks.has(r)) continue;
          const inMem = memCounts.get(r) || 0;
          const onTable = tableCounts.get(r) || 0;
          let rScore = 0;
          if (inMem === 4) rScore = 1000;
          else if (onTable === 3 && inMem >= 1) rScore = 950;
          else if (inMem + onTable >= 4) rScore = 500;
          else if (onTable > 0 && inMem > 0) rScore = inMem * 32 + onTable * 24;
          else if (inMem >= 3) rScore = 40;
          else if (inMem === 2) rScore = 20;
          else rScore = onTable * 4;
          if (rScore > pileBest) pileBest = rScore;
        }
        score = pileBest + this.rng() * 5;

        if (
          this.recentChurnPiles.includes(pile.index) &&
          unflipped.length > 1 &&
          pileBest < 500
        ) {
          score -= 28;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestPile = pile.index;
      }
    }

    return bestPile;
  }

  /**
   * Returns true if swapping hIdx <-> tIdx on activePile completes the bot's 6th and final pile,
   * leading directly to victory.
   */
  isWinningSwap(activePile, hIdx, tIdx) {
    for (const pile of this.game.piles[this.side]) {
      if (pile.index === activePile.index) continue;
      if (!isPileComplete(pile.cards)) return false;
    }

    const simCards = activePile.cards.slice();
    for (let i = 0; i < hIdx.length; i++) {
      simCards[hIdx[i]] = this.game.table[tIdx[i]];
    }
    return isPileComplete(simCards);
  }

  /**
   * Executes a single logical step for the bot and returns recommended ms delay until next step.
   */
  step() {
    if (this.game.status !== 'playing') return 350;
    const cfg = this.getConfig();
    const flippedRanks = this.game.getFlippedRanks();
    const activePile = this.game.getActivePile(this.side);

    // 1) If no pile in hand, pick one up
    if (!activePile) {
      this.pendingWinningSwapArmed = false;
      const targetIdx = this.chooseNextPileToPick(flippedRanks, cfg);
      if (targetIdx === null) return 600;

      const targetPile = this.game.getPile(this.side, targetIdx);
      // Slight hesitation if picking up an already-complete 6th pile would auto-win immediately
      const otherFiveDone = this.game.piles[this.side].every(
        (p) => p.index === targetIdx || isPileComplete(p.cards)
      );
      if (targetPile && otherFiveDone && isPileComplete(targetPile.cards) && !this.pendingWinningPickArmed) {
        this.pendingWinningPickArmed = true;
        this.emitStatus(`Bot sięga po ostatni stos #${targetIdx + 1}...`);
        return randBetween(cfg.winningSwapDelayMs[0], cfg.winningSwapDelayMs[1], this.rng);
      }
      this.pendingWinningPickArmed = false;

      const res = this.game.pickUpPile(this.side, targetIdx);
      if (!res.ok) return 450;

      const pile = this.game.getPile(this.side, targetIdx);
      this.rememberPile(targetIdx, pile.cards);
      this.emitStatus(`Bot przegląda stos #${targetIdx + 1}`);

      if (isPileComplete(pile.cards)) {
        return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
      }
      return randBetween(cfg.thinkDelayMs[0], cfg.thinkDelayMs[1], this.rng);
    }

    this.rememberPile(activePile.index, activePile.cards);

    // 2) If active pile is complete, flip it!
    if (isPileComplete(activePile.cards)) {
      this.pendingWinningSwapArmed = false;
      const res = this.game.flipActivePile(this.side);
      if (res.ok) {
        this.stagnation = 0;
        this.consecutiveNoMatchPicks = 0;
        this.recentChurnPiles = [];
        this.emitStatus(`Bot odwrócił gotowy stos (${res.rank})`);
      }
      return randBetween(cfg.pickDelayMs[0], cfg.pickDelayMs[1], this.rng);
    }

    // 2.5) Special rule: 4 identical cards on the table -> ALWAYS take all 4 into the current stack!
    if (isPileComplete(this.game.table) && !flippedRanks.has(this.game.table[0].rank)) {
      const hIdx = [0, 1, 2, 3];
      const tIdx = [0, 1, 2, 3];

      if (this.isWinningSwap(activePile, hIdx, tIdx)) {
        if (!this.pendingWinningSwapArmed) {
          this.pendingWinningSwapArmed = true;
          this.emitStatus(`Bot szykuje ostatnią wymianę (stos #${activePile.index + 1})...`);
          return randBetween(cfg.winningSwapDelayMs[0], cfg.winningSwapDelayMs[1], this.rng);
        }
      }
      this.pendingWinningSwapArmed = false;

      const res = this.game.swapCards(this.side, hIdx, tIdx);
      if (res.ok) {
        this.stagnation = 0;
        this.consecutiveNoMatchPicks = 0;
        this.rememberPile(activePile.index, activePile.cards);
        this.emitStatus(`Bot wymienił 4 karty (stos #${activePile.index + 1})`);
        if (res.completedNow) {
          return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
        }
        return randBetween(cfg.thinkDelayMs[0], cfg.thinkDelayMs[1], this.rng);
      }
    }

    // 2.6) If 3 identical cards sit on the table and we know ANOTHER unflipped stack has the 4th,
    // switch to that stack immediately so the bot can take all 3 at once!
    const tableCountsNow = countRanks(this.game.table);
    const activeCountsNow = countRanks(activePile.cards);
    for (const [tRank, tCount] of tableCountsNow.entries()) {
      if (tCount === 3 && !flippedRanks.has(tRank) && !activeCountsNow.has(tRank)) {
        const matchingOrUnknownOther = this.game.piles[this.side].find(
          (p) =>
            !p.flipped &&
            p.index !== activePile.index &&
            ((this.memory[p.index] && this.memory[p.index].includes(tRank)) || !this.memory[p.index])
        );
        if (matchingOrUnknownOther) {
          this.pendingWinningSwapArmed = false;
          this.game.putDownPile(this.side);
          this.emitStatus(`Bot odkłada stos #${activePile.index + 1}`);
          return randBetween(cfg.putDownDelayMs[0], cfg.putDownDelayMs[1], this.rng);
        }
      }
    }

    // 3) Evaluate best direct swap
    const scoredRanks = this.evaluateRanks(
      activePile.cards,
      this.game.table,
      activePile.index,
      flippedRanks,
      cfg
    );

    let chosen = scoredRanks[0] || null;
    // Never miss a move that completes 4-of-a-kind right away (including 3 on table + 1 in stack)
    if (
      scoredRanks.length > 1 &&
      chosen &&
      chosen.total < 4 &&
      this.rng() < cfg.missBestChance
    ) {
      chosen = scoredRanks[1];
    }

    const otherUnflippedCount = this.game.piles[this.side].filter(
      (p) => !p.flipped && p.index !== activePile.index
    ).length;

    // Direct improving swap (capped by cfg.maxSwap, EXCEPT when 3 matching cards on table + 1 in stack -> take all 3!)
    if (chosen && chosen.inTable > 0 && chosen.inHand > 0) {
      const tableIndices = [];
      for (let i = 0; i < this.game.table.length; i++) {
        if (this.game.table[i].rank === chosen.rank) tableIndices.push(i);
      }

      const giveCandidates = [];
      for (let i = 0; i < activePile.cards.length; i++) {
        const card = activePile.cards[i];
        if (card.rank !== chosen.rank) {
          const isDead = flippedRanks.has(card.rank) ? 1 : 0;
          giveCandidates.push({ index: i, isDead, tie: this.rng() });
        }
      }
      giveCandidates.sort((a, b) => b.isDead - a.isDead || a.tie - b.tie);

      const effectiveMaxSwap =
        chosen.inTable >= 3 && chosen.inHand >= 1 ? 4 : cfg.maxSwap;
      const swapCount = Math.min(tableIndices.length, giveCandidates.length, effectiveMaxSwap);
      if (swapCount > 0) {
        const hIdx = giveCandidates.slice(0, swapCount).map((c) => c.index);
        const tIdx = tableIndices.slice(0, swapCount);

        // Slight dramatic delay right before the final swap that wins the game
        if (this.isWinningSwap(activePile, hIdx, tIdx)) {
          if (!this.pendingWinningSwapArmed) {
            this.pendingWinningSwapArmed = true;
            this.emitStatus(`Bot szykuje ostatnią wymianę (stos #${activePile.index + 1})...`);
            return randBetween(cfg.winningSwapDelayMs[0], cfg.winningSwapDelayMs[1], this.rng);
          }
        }
        this.pendingWinningSwapArmed = false;

        const res = this.game.swapCards(this.side, hIdx, tIdx);
        if (res.ok) {
          this.stagnation = 0;
          this.consecutiveNoMatchPicks = 0;
          this.rememberPile(activePile.index, activePile.cards);
          this.emitStatus(
            swapCount === 1
              ? `Bot wymienił 1 kartę (stos #${activePile.index + 1})`
              : `Bot wymienił ${swapCount} karty (stos #${activePile.index + 1})`
          );
          if (res.completedNow) {
            return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
          }
          return randBetween(cfg.thinkDelayMs[0], cfg.thinkDelayMs[1], this.rng);
        }
      }
    }

    // 4) No direct match: prefer putting down and inspecting another pile first!
    this.consecutiveNoMatchPicks += 1;
    this.pendingWinningSwapArmed = false;
    if (
      otherUnflippedCount > 0 &&
      (this.rng() < cfg.switchPileChance || this.consecutiveNoMatchPicks < 2)
    ) {
      this.markChurn(activePile.index);
      this.game.putDownPile(this.side);
      this.emitStatus(`Bot odkłada stos #${activePile.index + 1}`);
      return randBetween(cfg.putDownDelayMs[0], cfg.putDownDelayMs[1], this.rng);
    }

    // 5) Deadlock avoidance / table refresh: pause calmly and swap ONLY 1 card
    this.stagnation += 1;
    if (this.stagnation < 4 && this.rng() > cfg.churnChance) {
      this.emitStatus('Bot czeka na lepszą kartę...');
      return randBetween(cfg.churnWaitMs[0], cfg.churnWaitMs[1], this.rng);
    }

    const handCounts = countRanks(activePile.cards);
    const keepRank = chosen ? chosen.rank : null;

    let giveCandidates = [];
    for (let i = 0; i < activePile.cards.length; i++) {
      const card = activePile.cards[i];
      const isDead = flippedRanks.has(card.rank);
      const count = handCounts.get(card.rank) || 0;
      if (isDead || card.rank !== keepRank) {
        giveCandidates.push({
          index: i,
          priority: isDead ? 3 : count === 1 ? 2 : 1,
          tie: this.rng(),
        });
      }
    }

    // Rare deadlock breaker (e.g. tied 2+2 or 4-of-a-kind blocked)
    if (giveCandidates.length === 0 || (this.stagnation >= 6 && activePile.cards.length > 0)) {
      const shuffled = shuffle([0, 1, 2, 3], this.rng);
      giveCandidates = shuffled.slice(0, 1).map((idx) => ({ index: idx, priority: 1, tie: 0 }));
    }

    giveCandidates.sort((a, b) => b.priority - a.priority || a.tie - b.tie);
    const churnTableCounts = countRanks(this.game.table);
    const tableOrder = shuffle([0, 1, 2, 3], this.rng);
    tableOrder.sort((a, b) => {
      const aRank = this.game.table[a].rank;
      const bRank = this.game.table[b].rank;
      const aDead = flippedRanks.has(aRank) ? 1 : 0;
      const bDead = flippedRanks.has(bRank) ? 1 : 0;
      if (aDead !== bDead) return aDead - bDead;
      // Avoid breaking pairs/triples on the table when churning a single card
      return (churnTableCounts.get(aRank) || 1) - (churnTableCounts.get(bRank) || 1);
    });

    // Always churn strictly 1 single card at a time so the player is never flooded
    const hIdx = [giveCandidates[0].index];
    const tIdx = [tableOrder[0]];

    if (this.isWinningSwap(activePile, hIdx, tIdx)) {
      if (!this.pendingWinningSwapArmed) {
        this.pendingWinningSwapArmed = true;
        this.emitStatus(`Bot szykuje ostatnią wymianę (stos #${activePile.index + 1})...`);
        return randBetween(cfg.winningSwapDelayMs[0], cfg.winningSwapDelayMs[1], this.rng);
      }
    }
    this.pendingWinningSwapArmed = false;

    const res = this.game.swapCards(this.side, hIdx, tIdx);
    if (res.ok) {
      this.consecutiveNoMatchPicks = 0;
      this.rememberPile(activePile.index, activePile.cards);
      this.markChurn(activePile.index);
      this.emitStatus(`Bot wymienił 1 kartę (stos #${activePile.index + 1})`);
      if (res.completedNow) {
        return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
      }
    }

    return randBetween(cfg.churnWaitMs[0], cfg.churnWaitMs[1], this.rng);
  }

  markChurn(pileIndex) {
    this.recentChurnPiles.push(pileIndex);
    if (this.recentChurnPiles.length > 2) {
      this.recentChurnPiles.shift();
    }
  }

  emitStatus(message) {
    this.lastMessage = message;
    this.onStatus(message);
  }
}
