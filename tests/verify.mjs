import assert from 'node:assert/strict';
import { IcecreamBot } from '../src/bot.js';
import { IcecreamGame, isPileComplete, PILES_PER_PLAYER } from '../src/game.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function testCoreRules() {
  const rng = mulberry32(42);
  const game = new IcecreamGame({ rng, difficulty: 'medium' });
  game.start();
  game.assertIntegrity();

  // Initial layout
  assert.equal(game.piles.player.length, 6);
  assert.equal(game.piles.bot.length, 6);
  assert.equal(game.table.length, 4);
  for (const p of game.piles.player) assert.equal(p.cards.length, 4);
  for (const p of game.piles.bot) assert.equal(p.cards.length, 4);

  // Cannot swap without active pile
  assert.equal(game.swapCards('player', [0], [0]).ok, false);

  // Pick up pile 0 (only one pile held at a time)
  assert.equal(game.pickUpPile('player', 0).ok, true);
  assert.equal(game.activePileIndex.player, 0);
  assert.equal(game.pickUpPile('player', 2).ok, true);
  assert.equal(game.activePileIndex.player, 2);

  // Reject mismatched swap counts & duplicate indices
  assert.equal(game.swapCards('player', [0, 1], [0]).ok, false);
  assert.equal(game.swapCards('player', [0, 0], [0, 1]).ok, false);
  assert.equal(game.swapCards('player', [], []).ok, false);
  assert.equal(game.swapCards('player', [0], [4]).ok, false);

  // Valid multi-card swap (2 <-> 2)
  const beforeHand = [game.piles.player[2].cards[0].id, game.piles.player[2].cards[1].id];
  const beforeTable = [game.table[1].id, game.table[3].id];
  const swapRes = game.swapCards('player', [0, 1], [1, 3]);
  assert.equal(swapRes.ok, true);
  assert.deepEqual(
    [game.piles.player[2].cards[0].id, game.piles.player[2].cards[1].id],
    beforeTable
  );
  assert.deepEqual([game.table[1].id, game.table[3].id], beforeHand);
  game.assertIntegrity();

  // Pause blocks actions
  game.pause();
  assert.equal(game.swapCards('player', [0], [0]).ok, false);
  game.resume();

  // Forced complete pile flip
  const p0 = game.piles.player[0];
  if (!isPileComplete(p0.cards)) {
    assert.equal(game.pickUpPile('player', 0).ok, true);
    assert.equal(game.flipActivePile('player').ok, false);
  }

  // Verify automatic win on completing the 6th pile without calling flipActivePile
  const winGame = new IcecreamGame({ rng: mulberry32(99), difficulty: 'easy' });
  winGame.start();
  const ranks = ['A', '2', '3', '4', '5', '6'];
  for (let i = 0; i < 5; i++) {
    winGame.piles.player[i].cards = [0, 1, 2, 3].map((s) => ({
      id: i * 10 + s,
      rank: ranks[i],
      suit: 'spades',
      symbol: '♠',
      color: 'dark',
      suitLabel: 'pik',
      value: i + 1,
    }));
    winGame.piles.player[i].flipped = true;
    winGame.piles.player[i].completedRank = ranks[i];
  }
  winGame.piles.player[5].cards = [
    { id: 90, rank: '6', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 6 },
    { id: 91, rank: '6', suit: 'hearts', symbol: '♥', color: 'red', suitLabel: 'kier', value: 6 },
    { id: 92, rank: '6', suit: 'clubs', symbol: '♣', color: 'dark', suitLabel: 'trefl', value: 6 },
    { id: 93, rank: 'K', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 13 },
  ];
  winGame.table[0] = {
    id: 94,
    rank: '6',
    suit: 'diamonds',
    symbol: '♦',
    color: 'red',
    suitLabel: 'karo',
    value: 6,
  };
  winGame.pickUpPile('player', 5);
  const winSwap = winGame.swapCards('player', [3], [0]);
  assert.equal(winSwap.ok, true);
  assert.equal(winSwap.autoWin, true);
  assert.equal(winGame.status, 'finished');
  assert.equal(winGame.winner, 'player');
  assert.equal(winGame.piles.player[5].flipped, true);

  // Verify bot pauses with extra delay right before executing its final winning swap
  const botWinGame = new IcecreamGame({ rng: mulberry32(123), difficulty: 'hard' });
  botWinGame.start();
  for (let i = 0; i < 5; i++) {
    botWinGame.piles.bot[i].cards = [0, 1, 2, 3].map((s) => ({
      id: 200 + i * 10 + s,
      rank: ranks[i],
      suit: 'spades',
      symbol: '♠',
      color: 'dark',
      suitLabel: 'pik',
      value: i + 1,
    }));
    botWinGame.piles.bot[i].flipped = true;
    botWinGame.piles.bot[i].completedRank = ranks[i];
  }
  botWinGame.piles.bot[5].cards = [
    { id: 290, rank: '7', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 7 },
    { id: 291, rank: '7', suit: 'hearts', symbol: '♥', color: 'red', suitLabel: 'kier', value: 7 },
    { id: 292, rank: '7', suit: 'clubs', symbol: '♣', color: 'dark', suitLabel: 'trefl', value: 7 },
    { id: 293, rank: 'Q', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 12 },
  ];
  botWinGame.table = [
    { id: 294, rank: '7', suit: 'diamonds', symbol: '♦', color: 'red', suitLabel: 'karo', value: 7 },
    { id: 295, rank: '9', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 9 },
    { id: 296, rank: '10', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 10 },
    { id: 297, rank: 'J', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 11 },
  ];
  botWinGame.pickUpPile('bot', 5);
  const testBot = new IcecreamBot(botWinGame, { side: 'bot', rng: mulberry32(7) });
  const hesitationMs = testBot.step();
  assert.equal(botWinGame.status, 'playing', 'Bot should pause before executing winning swap');
  assert.equal(hesitationMs >= 1050, true, 'Winning swap delay should be at least 1050ms on Hard');
  testBot.step();
  assert.equal(botWinGame.status, 'finished', 'Bot should execute winning swap after the delay');
  assert.equal(botWinGame.winner, 'bot');

  // Verify Easy bot takes ALL 3 matching cards at once when 3 are on the table and 1 is in its stack
  const tripleGame = new IcecreamGame({ rng: mulberry32(333), difficulty: 'easy' });
  tripleGame.start();
  tripleGame.piles.bot[0].cards = [
    { id: 301, rank: 'K', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 13 },
    { id: 302, rank: '2', suit: 'hearts', symbol: '♥', color: 'red', suitLabel: 'kier', value: 2 },
    { id: 303, rank: '5', suit: 'clubs', symbol: '♣', color: 'dark', suitLabel: 'trefl', value: 5 },
    { id: 304, rank: '8', suit: 'diamonds', symbol: '♦', color: 'red', suitLabel: 'karo', value: 8 },
  ];
  tripleGame.table = [
    { id: 305, rank: 'K', suit: 'hearts', symbol: '♥', color: 'red', suitLabel: 'kier', value: 13 },
    { id: 306, rank: 'K', suit: 'clubs', symbol: '♣', color: 'dark', suitLabel: 'trefl', value: 13 },
    { id: 307, rank: 'K', suit: 'diamonds', symbol: '♦', color: 'red', suitLabel: 'karo', value: 13 },
    { id: 308, rank: '9', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 9 },
  ];
  tripleGame.pickUpPile('bot', 0);
  const tripleBot = new IcecreamBot(tripleGame, { side: 'bot', rng: mulberry32(11) });
  tripleBot.step();
  assert.equal(isPileComplete(tripleGame.piles.bot[0].cards), true, 'Bot should take all 3 Kings at once');
  assert.equal(tripleGame.piles.bot[0].cards.every((c) => c.rank === 'K'), true);

  // Verify Easy bot ALWAYS takes all 4 identical cards from the table into any stack (4<->4 swap)
  const quadGame = new IcecreamGame({ rng: mulberry32(444), difficulty: 'easy' });
  quadGame.start();
  quadGame.piles.bot[0].cards = [
    { id: 401, rank: '2', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 2 },
    { id: 402, rank: '4', suit: 'hearts', symbol: '♥', color: 'red', suitLabel: 'kier', value: 4 },
    { id: 403, rank: '6', suit: 'clubs', symbol: '♣', color: 'dark', suitLabel: 'trefl', value: 6 },
    { id: 404, rank: '8', suit: 'diamonds', symbol: '♦', color: 'red', suitLabel: 'karo', value: 8 },
  ];
  quadGame.table = [
    { id: 405, rank: 'J', suit: 'spades', symbol: '♠', color: 'dark', suitLabel: 'pik', value: 11 },
    { id: 406, rank: 'J', suit: 'hearts', symbol: '♥', color: 'red', suitLabel: 'kier', value: 11 },
    { id: 407, rank: 'J', suit: 'clubs', symbol: '♣', color: 'dark', suitLabel: 'trefl', value: 11 },
    { id: 408, rank: 'J', suit: 'diamonds', symbol: '♦', color: 'red', suitLabel: 'karo', value: 11 },
  ];
  quadGame.pickUpPile('bot', 0);
  const quadBot = new IcecreamBot(quadGame, { side: 'bot', rng: mulberry32(19) });
  quadBot.step();
  assert.equal(isPileComplete(quadGame.piles.bot[0].cards), true, 'Bot should take all 4 Jacks at once');
  assert.equal(quadGame.piles.bot[0].cards.every((c) => c.rank === 'J'), true);
  assert.deepEqual(
    quadGame.table.map((c) => c.rank),
    ['2', '4', '6', '8'],
    'Bot should discard all 4 hand cards onto the table'
  );

  console.log('✓ Core rules & validation tests passed');
}

function testBotSimulations() {
  const difficulties = ['easy', 'medium', 'hard'];
  let totalGames = 0;
  let totalSteps = 0;
  let maxSteps = 0;

  for (const diff of difficulties) {
    for (let seed = 1; seed <= 10; seed++) {
      const rng = mulberry32(seed * 1337 + diff.length);
      const game = new IcecreamGame({ rng, difficulty: diff });
      game.start();

      const botA = new IcecreamBot(game, { side: 'player', rng: mulberry32(seed * 17) });
      const botB = new IcecreamBot(game, { side: 'bot', rng: mulberry32(seed * 31) });

      let steps = 0;
      const STEP_LIMIT = 4000;
      while (game.status === 'playing' && steps < STEP_LIMIT) {
        if (steps % 2 === 0) botA.step();
        else botB.step();
        game.assertIntegrity();
        steps += 1;
      }

      assert.equal(
        game.status,
        'finished',
        `Simulation stalled on ${diff} seed ${seed} (steps=${steps}, player=${game.getCompletedCount('player')}/6, bot=${game.getCompletedCount('bot')}/6)`
      );
      assert.equal(game.getCompletedCount(game.winner), PILES_PER_PLAYER);
      game.assertIntegrity();

      totalGames += 1;
      totalSteps += steps;
      if (steps > maxSteps) maxSteps = steps;
    }
  }

  console.log(
    `✓ ${totalGames} bot-vs-bot simulations finished cleanly (avg ${Math.round(totalSteps / totalGames)} steps, max ${maxSteps} steps)`
  );
}

testCoreRules();
testBotSimulations();
