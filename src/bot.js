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
    memoryChance: 0.65,
    maxSwap: 1,
    avoidsFlippedRanks: false,
    missBestChance: 0.18,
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
    missBestChance: 0.06,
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
  },
};

const MAX_RECENT_DISCARD_TABOO = 3; // Table has 4 cards, so <= 3 keeps at least 1 card non-taboo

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

  getOpponentSwapCount() {
    return this.side === 'bot' ? this.game.stats.playerSwaps : this.game.stats.botSwaps;
  }

  getTableSignature() {
    return this.game.table.map((c) => c.id).join(',');
  }

  reset() {
    this.stop();
    // memory[pileIndex] = array of remembered rank strings or null
    this.memory = Array(PILES_PER_PLAYER).fill(null);
    this.checkedForCurrentTable = new Set();
    this.lastTableSignature = '';
    this.lastSeenOpponentSwaps = 0;
    this.churnsSinceOpponentSwap = 0;
    this.recentDiscardedIds = []; // FIFO queue (max 3) of card IDs thrown onto table by this bot
    this.recentChurnedPiles = [];
    this.forcedNextPile = null;
    this.stagnation = 0;
    this.pendingWinningSwapArmed = false;
    this.pendingWinningPickArmed = false;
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

  syncTableAndOpponentState() {
    const sig = this.getTableSignature();
    if (sig !== this.lastTableSignature) {
      this.lastTableSignature = sig;
      this.checkedForCurrentTable.clear();
    }

    const oppSwaps = this.getOpponentSwapCount();
    if (oppSwaps !== this.lastSeenOpponentSwaps) {
      this.lastSeenOpponentSwaps = oppSwaps;
      this.churnsSinceOpponentSwap = 0;
    }
  }

  recordDiscardedCards(cards) {
    for (const card of cards) {
      if (!card) continue;
      const existingIdx = this.recentDiscardedIds.indexOf(card.id);
      if (existingIdx !== -1) {
        this.recentDiscardedIds.splice(existingIdx, 1);
      }
      this.recentDiscardedIds.push(card.id);
      while (this.recentDiscardedIds.length > MAX_RECENT_DISCARD_TABOO) {
        this.recentDiscardedIds.shift();
      }
    }
  }

  isTabooTableCard(card) {
    return Boolean(card && this.recentDiscardedIds.includes(card.id));
  }

  rememberPile(pileIndex, cards, alwaysRemember = false) {
    const cfg = this.getConfig();
    if (alwaysRemember || !this.memory[pileIndex] || this.rng() <= cfg.memoryChance) {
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
    const otherClaims = this.getOtherPileClaims(pileIndex, flippedRanks);

    // Count available table cards per rank:
    // - fullTableCounts includes all table cards (allowed when completing 4-of-a-kind!)
    // - nonTabooTableCounts excludes cards this bot just threw onto the table itself
    const fullTableCounts = countRanks(tableCards);
    const nonTabooTableCounts = new Map();
    for (const c of tableCards) {
      if (!this.isTabooTableCard(c)) {
        nonTabooTableCounts.set(c.rank, (nonTabooTableCounts.get(c.rank) || 0) + 1);
      }
    }

    let maxInHand = 0;
    for (const [r, c] of handCounts.entries()) {
      if (!flippedRanks.has(r) && c > maxInHand) maxInHand = c;
    }

    const candidateRanks = new Set([...handCounts.keys(), ...fullTableCounts.keys()]);
    const scored = [];

    for (const rank of candidateRanks) {
      const isFlipped = flippedRanks.has(rank);
      if (isFlipped && cfg.avoidsFlippedRanks) continue;

      const inHand = handCounts.get(rank) || 0;
      const rawInTable = fullTableCounts.get(rank) || 0;
      const completesFour = !isFlipped && inHand + rawInTable >= 4;
      const inTable = completesFour ? rawInTable : nonTabooTableCounts.get(rank) || 0;
      const total = Math.min(4, inHand + inTable);
      const claimStrength = otherClaims.get(rank) || 0;

      // Key anti-loop scoring: 2 already in hand (2+0) MUST score higher than 1 in hand + 1 on table (1+1),
      // so the bot never breaks an existing pair to chase a singleton on the table!
      let score = 0;
      if (total === 4) score += 1000;
      score += total * 42;
      score += inHand * 24;
      if (inTable > 0 && inHand > 0 && total > maxInHand) {
        score += 18;
      }
      if (isFlipped) score -= 500;
      if (claimStrength >= inHand && total < 4) {
        score -= claimStrength * 16;
      }
      score += this.rng() * 2;

      scored.push({ rank, inHand, inTable, total, score, isFlipped, completesFour });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored;
  }

  /**
   * Checks whether pile (using remembered ranks) has a genuine strictly-improving swap with the current table.
   */
  memorizedPileHasImprovingMatch(memRanks, flippedRanks, cfg) {
    if (!memRanks) return false;
    const memCounts = new Map();
    let maxInMem = 0;
    let hasSingletonOrDead = false;
    for (const r of memRanks) {
      const next = (memCounts.get(r) || 0) + 1;
      memCounts.set(r, next);
    }
    for (const [r, c] of memCounts.entries()) {
      if (!flippedRanks.has(r) && c > maxInMem) maxInMem = c;
      if (flippedRanks.has(r) || c === 1) hasSingletonOrDead = true;
    }
    if (maxInMem === 4) return true;

    const fullTableCounts = countRanks(this.game.table);
    const nonTabooCounts = new Map();
    for (const c of this.game.table) {
      if (!this.isTabooTableCard(c)) {
        nonTabooCounts.set(c.rank, (nonTabooCounts.get(c.rank) || 0) + 1);
      }
    }

    for (const [r, inMem] of memCounts.entries()) {
      if (cfg.avoidsFlippedRanks && flippedRanks.has(r)) continue;
      const rawTable = fullTableCounts.get(r) || 0;
      if (!flippedRanks.has(r) && inMem + rawTable >= 4) return true;
      const usableTable = nonTabooCounts.get(r) || 0;
      if (usableTable <= 0) continue;
      const potential = Math.min(4, inMem + usableTable);
      const swapCap = rawTable >= 3 && inMem >= 1 ? 4 : cfg.maxSwap;
      const gained = Math.min(usableTable, 4 - inMem, swapCap);
      const newCount = inMem + gained;
      if (newCount > maxInMem) return true;
      if (potential > maxInMem && hasSingletonOrDead) return true;
    }
    return false;
  }

  chooseNextPileToPick(flippedRanks, cfg) {
    const unflipped = this.game.piles[this.side].filter((p) => !p.flipped);
    if (unflipped.length === 0) return null;

    if (
      this.forcedNextPile !== null &&
      unflipped.some((p) => p.index === this.forcedNextPile)
    ) {
      const idx = this.forcedNextPile;
      this.forcedNextPile = null;
      return idx;
    }
    this.forcedNextPile = null;

    const tableCounts = countRanks(this.game.table);
    const tableIsFourOfAKind =
      isPileComplete(this.game.table) && !flippedRanks.has(this.game.table[0].rank);

    let bestPile = null;
    let bestScore = -Infinity;

    for (const pile of unflipped) {
      const memRanks = this.memory[pile.index];
      const alreadyChecked = this.checkedForCurrentTable.has(pile.index);
      let score = 0;

      if (tableIsFourOfAKind) {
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
        // Always inspect unknown stacks before revisiting stalled known ones
        score = 160 + this.rng() * 20;
      } else {
        const memCounts = new Map();
        for (const r of memRanks) {
          memCounts.set(r, (memCounts.get(r) || 0) + 1);
        }

        const hasMatch = this.memorizedPileHasImprovingMatch(memRanks, flippedRanks, cfg);
        let pileBest = -20;

        for (const [r, inMem] of memCounts.entries()) {
          if (cfg.avoidsFlippedRanks && flippedRanks.has(r)) continue;
          const onTable = tableCounts.get(r) || 0;
          let rScore = 0;
          if (inMem === 4 && !flippedRanks.has(r)) rScore = 1100;
          else if (onTable === 3 && inMem >= 1 && !flippedRanks.has(r)) rScore = 980;
          else if (inMem + onTable >= 4 && !flippedRanks.has(r)) rScore = 700;
          else if (hasMatch && onTable > 0) rScore = 200 + inMem * 35 + onTable * 25;
          else rScore = inMem * 10;
          if (rScore > pileBest) pileBest = rScore;
        }

        score = pileBest + this.rng() * 4;
        if (alreadyChecked && !hasMatch && pileBest < 700) {
          score -= 180;
        }
        if (this.recentChurnedPiles.includes(pile.index) && unflipped.length > 1 && pileBest < 700) {
          score -= 90;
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
    this.syncTableAndOpponentState();

    const cfg = this.getConfig();
    const flippedRanks = this.game.getFlippedRanks();
    const activePile = this.game.getActivePile(this.side);
    const unflippedPiles = this.game.piles[this.side].filter((p) => !p.flipped);

    // 1) If no pile in hand, pick one up (unless all stacks were already checked for this exact table and we already churned!)
    if (!activePile) {
      this.pendingWinningSwapArmed = false;

      const anyUrgentMove = unflippedPiles.some((p) => {
        const mem = this.memory[p.index];
        if (!mem) return true; // uninspected stack
        return this.memorizedPileHasImprovingMatch(mem, flippedRanks, cfg);
      });
      const tableIsQuad =
        isPileComplete(this.game.table) && !flippedRanks.has(this.game.table[0].rank);
      const maxChurnsWithoutOpponent = Math.max(1, unflippedPiles.length);

      if (!anyUrgentMove && !tableIsQuad && this.churnsSinceOpponentSwap >= maxChurnsWithoutOpponent) {
        this.emitStatus('Bot czeka na lepszą kartę...');
        return randBetween(cfg.churnWaitMs[0], cfg.churnWaitMs[1], this.rng);
      }

      const targetIdx = this.chooseNextPileToPick(flippedRanks, cfg);
      if (targetIdx === null) return 600;

      const targetPile = this.game.getPile(this.side, targetIdx);
      const otherFiveDone = this.game.piles[this.side].every(
        (p) => p.index === targetIdx || isPileComplete(p.cards)
      );
      if (
        targetPile &&
        otherFiveDone &&
        isPileComplete(targetPile.cards) &&
        !this.pendingWinningPickArmed
      ) {
        this.pendingWinningPickArmed = true;
        this.emitStatus(`Bot sięga po ostatni stos #${targetIdx + 1}...`);
        return randBetween(cfg.winningSwapDelayMs[0], cfg.winningSwapDelayMs[1], this.rng);
      }
      this.pendingWinningPickArmed = false;

      const res = this.game.pickUpPile(this.side, targetIdx);
      if (!res.ok) return 450;

      const pile = this.game.getPile(this.side, targetIdx);
      this.rememberPile(targetIdx, pile.cards, true);
      this.checkedForCurrentTable.add(targetIdx);
      this.emitStatus(`Bot przegląda stos #${targetIdx + 1}`);

      if (isPileComplete(pile.cards)) {
        return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
      }
      return randBetween(cfg.thinkDelayMs[0], cfg.thinkDelayMs[1], this.rng);
    }

    // Always keep accurate memory of the stack currently held in hand
    this.rememberPile(activePile.index, activePile.cards, true);
    this.checkedForCurrentTable.add(activePile.index);

    // 2) If active pile is complete, flip it!
    if (isPileComplete(activePile.cards)) {
      this.pendingWinningSwapArmed = false;
      const res = this.game.flipActivePile(this.side);
      if (res.ok) {
        this.stagnation = 0;
        this.churnsSinceOpponentSwap = 0;
        this.recentDiscardedIds = [];
        this.checkedForCurrentTable.clear();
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
        this.recordDiscardedCards(res.outCards);
        this.lastTableSignature = this.getTableSignature();
        this.checkedForCurrentTable.clear();
        this.stagnation = 0;
        this.rememberPile(activePile.index, activePile.cards, true);
        this.emitStatus(`Bot wymienił 4 karty (stos #${activePile.index + 1})`);
        if (res.completedNow) {
          return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
        }
        return randBetween(cfg.thinkDelayMs[0], cfg.thinkDelayMs[1], this.rng);
      }
    }

    // 2.6) If 3 identical cards sit on the table and we REMEMBER another unflipped stack has the 4th,
    // switch directly to that exact stack so the bot can take all 3 at once!
    const tableCountsNow = countRanks(this.game.table);
    const handCounts = countRanks(activePile.cards);
    for (const [tRank, tCount] of tableCountsNow.entries()) {
      if (tCount === 3 && !flippedRanks.has(tRank) && !handCounts.has(tRank)) {
        const knownMatch = unflippedPiles.find(
          (p) =>
            p.index !== activePile.index &&
            this.memory[p.index] &&
            this.memory[p.index].includes(tRank)
        );
        if (knownMatch) {
          this.pendingWinningSwapArmed = false;
          this.forcedNextPile = knownMatch.index;
          this.game.putDownPile(this.side);
          this.emitStatus(`Bot odkłada stos #${activePile.index + 1}`);
          return randBetween(cfg.putDownDelayMs[0], cfg.putDownDelayMs[1], this.rng);
        }
      }
    }

    // 3) Evaluate best STRICTLY IMPROVING direct swap
    const scoredRanks = this.evaluateRanks(
      activePile.cards,
      this.game.table,
      activePile.index,
      flippedRanks,
      cfg
    );

    let chosen = scoredRanks[0] || null;
    if (
      scoredRanks.length > 1 &&
      chosen &&
      chosen.total < 4 &&
      this.rng() < cfg.missBestChance
    ) {
      chosen = scoredRanks[1];
    }

    let currentBestInHand = 0;
    for (const [r, c] of handCounts.entries()) {
      if (!flippedRanks.has(r) && c > currentBestInHand) currentBestInHand = c;
    }

    if (chosen && chosen.inTable > 0 && chosen.inHand > 0) {
      const tableIndices = [];
      for (let i = 0; i < this.game.table.length; i++) {
        const tCard = this.game.table[i];
        if (tCard.rank === chosen.rank && (chosen.completesFour || !this.isTabooTableCard(tCard))) {
          tableIndices.push(i);
        }
      }

      // Only give away cards from strictly smaller groups (or dead cards) so we NEVER break an existing pair for another pair!
      const giveCandidates = [];
      for (let i = 0; i < activePile.cards.length; i++) {
        const card = activePile.cards[i];
        if (card.rank === chosen.rank) continue;
        const isDead = flippedRanks.has(card.rank) ? 1 : 0;
        const groupSize = handCounts.get(card.rank) || 1;
        giveCandidates.push({ index: i, isDead, groupSize, tie: this.rng() });
      }
      // Dead cards first, then singletons (groupSize=1), then pairs (groupSize=2)
      giveCandidates.sort(
        (a, b) => b.isDead - a.isDead || a.groupSize - b.groupSize || a.tie - b.tie
      );

      const effectiveMaxSwap =
        chosen.inTable >= 3 && chosen.inHand >= 1 ? 4 : cfg.maxSwap;
      const rawSwapCount = Math.min(tableIndices.length, giveCandidates.length, effectiveMaxSwap);
      const newChosenCount = chosen.inHand + rawSwapCount;
      const targetPotential = Math.min(4, chosen.inHand + tableIndices.length);
      const maxGivenGroup =
        rawSwapCount > 0
          ? Math.max(
              ...giveCandidates
                .slice(0, rawSwapCount)
                .map((c) => (c.isDead ? 0 : c.groupSize))
            )
          : 0;

      // Strict monotonic hand progress (eliminates all 2+0 <-> 1+1 and 2+2 ping-pong loops!):
      // - either directly raises the best matching group size in hand (1->2, 2->3, 3->4, 1->4),
      // - OR steps 1->2 on Easy (maxSwap=1) when >=2 matching cards already sit on the table (targetPotential > currentBestInHand)
      //   by discarding only a dead/singleton card.
      const isStrictUpgrade =
        newChosenCount === 4 ||
        (newChosenCount > currentBestInHand && newChosenCount > maxGivenGroup) ||
        (targetPotential > currentBestInHand &&
          targetPotential > maxGivenGroup &&
          maxGivenGroup <= 1);

      if (rawSwapCount > 0 && isStrictUpgrade) {
        const hIdx = giveCandidates.slice(0, rawSwapCount).map((c) => c.index);
        const tIdx = tableIndices.slice(0, rawSwapCount);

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
          this.recordDiscardedCards(res.outCards);
          this.lastTableSignature = this.getTableSignature();
          this.checkedForCurrentTable.clear();
          this.checkedForCurrentTable.add(activePile.index);
          this.stagnation = 0;
          this.rememberPile(activePile.index, activePile.cards, true);
          this.emitStatus(
            rawSwapCount === 1
              ? `Bot wymienił 1 kartę (stos #${activePile.index + 1})`
              : `Bot wymienił ${rawSwapCount} karty (stos #${activePile.index + 1})`
          );
          if (res.completedNow) {
            return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
          }
          return randBetween(cfg.thinkDelayMs[0], cfg.thinkDelayMs[1], this.rng);
        }
      }
    }

    // 4) No improving match on this stack: check if another unflipped stack hasn't been checked yet or has an improving match!
    this.pendingWinningSwapArmed = false;
    const betterOrUncheckedOther = unflippedPiles.find((p) => {
      if (p.index === activePile.index) return false;
      const mem = this.memory[p.index];
      if (!mem) return true;
      if (this.memorizedPileHasImprovingMatch(mem, flippedRanks, cfg)) return true;
      return !this.checkedForCurrentTable.has(p.index);
    });

    if (betterOrUncheckedOther) {
      this.forcedNextPile = betterOrUncheckedOther.index;
      this.game.putDownPile(this.side);
      this.emitStatus(`Bot odkłada stos #${activePile.index + 1}`);
      return randBetween(cfg.putDownDelayMs[0], cfg.putDownDelayMs[1], this.rng);
    }

    // 5) All unflipped stacks were checked for this table state and none can improve.
    // Allow at most 1 churn per unflipped stack while waiting on the opponent, and NEVER take back a taboo card!
    const maxChurnsWithoutOpponent = Math.max(1, unflippedPiles.length);
    if (this.churnsSinceOpponentSwap >= maxChurnsWithoutOpponent) {
      this.game.putDownPile(this.side);
      this.emitStatus('Bot czeka na lepszą kartę...');
      return randBetween(cfg.churnWaitMs[0], cfg.churnWaitMs[1], this.rng);
    }

    this.stagnation += 1;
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

    // Break symmetrical deadlocks (e.g. both players holding 2 cards of the same rank for many turns)
    if (giveCandidates.length === 0 || (this.stagnation >= 5 && activePile.cards.length > 0)) {
      const shuffled = shuffle([0, 1, 2, 3], this.rng);
      giveCandidates = [{ index: shuffled[0], priority: 1, tie: 0 }];
    }
    giveCandidates.sort((a, b) => b.priority - a.priority || a.tie - b.tie);

    const churnTableCounts = countRanks(this.game.table);
    let tableCandidates = shuffle([0, 1, 2, 3], this.rng).filter(
      (ti) => !this.isTabooTableCard(this.game.table[ti])
    );
    if (tableCandidates.length === 0) {
      tableCandidates = shuffle([0, 1, 2, 3], this.rng);
    }
    tableCandidates.sort((a, b) => {
      const aRank = this.game.table[a].rank;
      const bRank = this.game.table[b].rank;
      const aDead = flippedRanks.has(aRank) ? 1 : 0;
      const bDead = flippedRanks.has(bRank) ? 1 : 0;
      if (aDead !== bDead) return aDead - bDead;
      // Avoid breaking pairs/triples on the table when churning 1 card
      return (churnTableCounts.get(aRank) || 1) - (churnTableCounts.get(bRank) || 1);
    });

    const hIdx = [giveCandidates[0].index];
    const tIdx = [tableCandidates[0]];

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
      this.churnsSinceOpponentSwap += 1;
      this.recordDiscardedCards(res.outCards);
      this.recentChurnedPiles.push(activePile.index);
      if (this.recentChurnedPiles.length > Math.max(1, unflippedPiles.length - 1)) {
        this.recentChurnedPiles.shift();
      }
      this.lastTableSignature = this.getTableSignature();
      this.rememberPile(activePile.index, activePile.cards, true);
      this.emitStatus(`Bot wymienił 1 kartę (stos #${activePile.index + 1})`);
      if (res.completedNow) {
        return randBetween(cfg.flipDelayMs[0], cfg.flipDelayMs[1], this.rng);
      }
      // Put down after churning if other stacks remain so we rotate cleanly instead of churning the same stack twice
      if (unflippedPiles.length > 1) {
        this.game.putDownPile(this.side);
      }
    }

    return randBetween(cfg.churnWaitMs[0], cfg.churnWaitMs[1], this.rng);
  }

  emitStatus(message) {
    this.lastMessage = message;
    this.onStatus(message);
  }
}
