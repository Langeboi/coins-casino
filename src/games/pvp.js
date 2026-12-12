// Shared pieces of the player-vs-player games (coinflip, jackpot).
// The house never takes a side in a PvP pot (except the coinflip house bot): it keeps config.pvp.houseCut of
// every pot. Stakes are taken from the balance when they go in, but only count towards wagering, levels and
// rakeback once the game is decided, because an open coinflip can be cancelled and a lone jackpot entry
// taken back. Counting them earlier would let a player clear deposit wagering by putting money in and out.
const config = require('../config');
const bonus = require('../bonus');
const vip = require('../vip');
const turnover = require('../turnover');
const limits = require('../limits');
const { AppError } = require('../errors');

const displayName = (first, last) => `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;

// Inside the transaction that puts a stake in.
function assertCanPlay(db, userId) {
  limits.assertNotExcluded(db, userId, 'place bets');
  if (!config.pvp.allowWithBonus && bonus.active(db, userId)) {
    throw new AppError('PvP games are closed while a bonus is active. Finish the wagering or forfeit the bonus on the Bonuses page.');
  }
}

// Inside the transaction that decides the game: counts the stake like any other bet.
function countWager(db, userId, amount, game) {
  bonus.onWager(db, userId, amount, game);
  vip.onWager(db, userId, amount, game);
  turnover.onWager(db, userId, amount);
}

// Pot after the house cut, in whole cents (rounded down for the player, so the cut is never under houseCut).
const rakeOf = (pot) => Math.ceil(pot * config.pvp.houseCut);

// Long-poll support, like crash: every change bumps the version and wakes the waiting requests.
function changeFeed() {
  let version = 1;
  const waiters = new Set();
  return {
    get version() { return version; },
    changed() {
      version++;
      for (const w of waiters) w();
      waiters.clear();
    },
    wait(since, maxMs) {
      if (Number(since) !== version) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => { clearTimeout(t); waiters.delete(done); resolve(); };
        const t = setTimeout(done, maxMs);
        t.unref?.();
        waiters.add(done);
      });
    },
  };
}

module.exports = { displayName, assertCanPlay, countWager, rakeOf, changeFeed };
