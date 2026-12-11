const { birthdaysToday, firstName } = require('../utils');
const { initials } = require('./tasks');

// Today's birthday people, each with the wishes they got today. Their cake has one candle for every
// teammate; a wish lights it. Never the year of birth (age stays private).
function birthdayParties(db, today) {
  return birthdaysToday(db.users, today).map((u) => ({
    id: u.id, name: u.name, first: firstName(u.name), initials: initials(u.name), photo: u.photo || '',
    team: db.users.filter((x) => x.active && x.role !== 'viewer' && x.id !== u.id).length,
    wishes: (db.birthdayWishes || []).filter((w) => w.toId === u.id && w.date === today).map((w) => {
      const from = db.users.find((x) => x.id === w.fromId) || { name: 'A teammate' };
      return { fromId: w.fromId, text: w.text, loved: !!w.loved, name: from.name, initials: initials(from.name), photo: from.photo || '' };
    })
  }));
}

// The line under "Happy Birthday" for the person looking at it.
function partyLine(party, userId) {
  const lit = party.wishes.length;
  if (party.id === userId) {
    if (!lit) return 'Every wish from your team will light a candle on your cake.';
    return lit === 1 ? 'You have a wish from your team.' : `You have ${lit} wishes from your team.`;
  }
  if (lit >= party.team) return `Every candle is lit. The whole team wished ${party.first}!`;
  const mine = party.wishes.some((w) => w.fromId === userId);
  if (mine) return `Your candle is lit. ${lit} of ${party.team} are glowing so far.`;
  return lit ? `${lit} of ${party.team} candles are lit. Send a wish to light yours.` : 'One candle for each of us. Be the first to light yours.';
}

module.exports = { birthdayParties, partyLine };
