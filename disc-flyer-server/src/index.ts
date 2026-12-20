// Disc Flyer: SpacetimeDB module. Publishes the persistent world:
// players (progress + last position), shared mining drills, trade post inventories, owned freighters/haulers, invites.
// Everything is a plain public table of strings and numbers so the browser game can read it through the HTTP API.
import { schema, table, t, SenderError } from 'spacetimedb/server';
import type { Infer } from 'spacetimedb';

const player = table(
  { name: 'player', public: true },
  {
    owner: t.string().primaryKey(), // hex of the SpacetimeDB identity that registered this name
    nick: t.string().unique(), // the player's name (not called `name`: that clashes with the table's own accessor)
    credits: t.f64(),
    inv: t.string(), // JSON [iron,copper,gold,crystal,void]
    drills: t.string(), // JSON drills in hand per ore
    lasers: t.u32(), // bitmask of owned laser upgrades
    spawned: t.bool(), // true once a position has been saved
    px: t.f64(), py: t.f64(), pz: t.f64(),
    qx: t.f64(), qy: t.f64(), qz: t.f64(), qw: t.f64(),
    vx: t.f64(), vy: t.f64(), vz: t.f64(),
    spd: t.f64(),
    vis: t.bool(),
    fire: t.bool(),
    seen: t.f64(), // server time (ms) of the last sync: "online" means this is recent
  }
);

const drill = table(
  { name: 'drill', public: true },
  {
    id: t.u32().primaryKey().autoInc(),
    sys: t.string(), // solar system grid key "x,y,z"
    planet: t.u32(), // index into that system's planets
    k: t.u32(), // ore type
    owner: t.string(), // player name
    px: t.f64(), py: t.f64(), pz: t.f64(),
    qx: t.f64(), qy: t.f64(), qz: t.f64(), qw: t.f64(),
    t0: t.f64(), // server seconds when production (re)started
  }
);

const depot = table(
  { name: 'depot', public: true },
  {
    post: t.string().primaryKey(), // "x,y,z#stationIndex"
    data: t.string(), // JSON {player:[5],freighters:[5],haulers:[5]}
  }
);

const fleet = table(
  { name: 'fleet', public: true },
  {
    id: t.u32().primaryKey().autoInc(),
    owner: t.string(),
    kind: t.string(), // 'f' freighter, 'h' hauler
    k: t.u32(),
    sys: t.string(),
    post: t.u32(),
    earned: t.f64(),
    trips: t.u32(),
  }
);

const invites = table(
  { name: 'invites', public: true },
  {
    id: t.u32().primaryKey().autoInc(),
    src: t.string(),
    dest: t.string(),
    ts: t.f64(),
    status: t.string(), // pending | accepted | declined
  }
);

const spacetimedb = schema({ player, drill, depot, fleet, invites });
export default spacetimedb;

const nowMs = (ctx: { timestamp: { microsSinceUnixEpoch: bigint } }) => Number(ctx.timestamp.microsSinceUnixEpoch / 1000n);
const NAME_RE = /^[a-z0-9_-]{2,16}$/;
const ZERO5 = '[0,0,0,0,0]';

// Sign in: the first call from a new identity claims the name, later calls just reconnect that identity.
export const register = spacetimedb.reducer({ name: t.string() }, (ctx, { name }) => {
  const hex = ctx.sender.toHexString();
  const mine = ctx.db.player.owner.find(hex);
  if (mine) {
    ctx.db.player.owner.update({ ...mine, seen: nowMs(ctx) });
    return;
  }
  const n = name.trim().toLowerCase();
  if (!NAME_RE.test(n)) throw new SenderError('Names are 2 to 16 letters, numbers, - or _');
  if (ctx.db.player.nick.find(n)) throw new SenderError('That name is taken');
  ctx.db.player.insert({
    owner: hex, nick: n, credits: 0, inv: ZERO5, drills: ZERO5, lasers: 1, spawned: false,
    px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, spd: 0, vis: true, fire: false,
    seen: nowMs(ctx),
  });
});

type PlayerRow = Infer<typeof player.rowType>;
const me = (ctx: { sender: { toHexString(): string }; db: any }) => {
  const p = ctx.db.player.owner.find(ctx.sender.toHexString());
  if (!p) throw new SenderError('Sign in first');
  return p as PlayerRow;
};
const fin = (...n: number[]) => n.every(Number.isFinite);

// Live presence, sent several times a second. Also stores where you were, so you resume there.
export const sync = spacetimedb.reducer(
  {
    px: t.f64(), py: t.f64(), pz: t.f64(),
    qx: t.f64(), qy: t.f64(), qz: t.f64(), qw: t.f64(),
    vx: t.f64(), vy: t.f64(), vz: t.f64(),
    spd: t.f64(), vis: t.bool(), fire: t.bool(),
  },
  (ctx, a) => {
    const p = me(ctx);
    if (!fin(a.px, a.py, a.pz, a.qx, a.qy, a.qz, a.qw, a.vx, a.vy, a.vz, a.spd)) throw new SenderError('Bad state');
    ctx.db.player.owner.update({ ...p, ...a, spawned: true, seen: nowMs(ctx) });
  }
);

// Your progress: credits, cargo, drills in hand and laser upgrades.
export const savestate = spacetimedb.reducer(
  { credits: t.f64(), inv: t.string(), drills: t.string(), lasers: t.u32() },
  (ctx, a) => {
    const p = me(ctx);
    if (!fin(a.credits) || a.credits < 0 || a.inv.length > 200 || a.drills.length > 200) throw new SenderError('Bad state');
    ctx.db.player.owner.update({ ...p, credits: a.credits, inv: a.inv, drills: a.drills, lasers: a.lasers, seen: nowMs(ctx) });
  }
);

// Invites between friends (everyone who signed in).
export const sendinvite = spacetimedb.reducer({ dest: t.string() }, (ctx, { dest }) => {
  const p = me(ctx);
  const d = ctx.db.player.nick.find(dest);
  if (!d || d.nick === p.nick) throw new SenderError('No such friend');
  const now = nowMs(ctx);
  for (const i of ctx.db.invites.iter()) {
    if (now - i.ts > 5 * 60_000) ctx.db.invites.id.delete(i.id);
    else if (i.src === p.nick && i.dest === dest && i.status === 'pending') ctx.db.invites.id.delete(i.id);
  }
  ctx.db.invites.insert({ id: 0, src: p.nick, dest, ts: now, status: 'pending' });
});

export const answerinvite = spacetimedb.reducer({ id: t.u32(), accept: t.bool() }, (ctx, { id, accept }) => {
  const p = me(ctx);
  const i = ctx.db.invites.id.find(id);
  if (!i || i.dest !== p.nick) throw new SenderError('No such invite');
  ctx.db.invites.id.update({ ...i, status: accept ? 'accepted' : 'declined' });
});

// Mining drills live in the world: anyone sees them, only the owner can collect.
export const placedrill = spacetimedb.reducer(
  {
    sys: t.string(), planet: t.u32(), k: t.u32(),
    px: t.f64(), py: t.f64(), pz: t.f64(),
    qx: t.f64(), qy: t.f64(), qz: t.f64(), qw: t.f64(),
  },
  (ctx, a) => {
    const p = me(ctx);
    if (a.k > 4 || a.planet > 12 || a.sys.length > 40) throw new SenderError('Bad drill');
    if (!fin(a.px, a.py, a.pz, a.qx, a.qy, a.qz, a.qw)) throw new SenderError('Bad drill');
    // The limit is per player and per planet: other players' drills never use up yours.
    let mineHere = 0;
    for (const d of ctx.db.drill.iter()) if (d.sys === a.sys && d.planet === a.planet && d.owner === p.nick) mineHere++;
    if (mineHere >= 8) throw new SenderError('You already have 8 drills on this planet');
    ctx.db.drill.insert({
      id: 0, sys: a.sys, planet: a.planet, k: a.k, owner: p.nick,
      px: a.px, py: a.py, pz: a.pz, qx: a.qx, qy: a.qy, qz: a.qz, qw: a.qw,
      t0: nowMs(ctx) / 1000,
    });
  }
);

export const collectdrill = spacetimedb.reducer({ id: t.u32(), t0: t.f64() }, (ctx, { id, t0 }) => {
  const p = me(ctx);
  const d = ctx.db.drill.id.find(id);
  if (!d || d.owner !== p.nick) throw new SenderError('Not your drill');
  const now = nowMs(ctx) / 1000;
  if (!fin(t0) || t0 < d.t0 || t0 > now + 5) throw new SenderError('Bad time');
  ctx.db.drill.id.update({ ...d, t0 });
});

// Trade post inventories (what players, freighters and haulers dropped off). Deltas, so two players never overwrite each other.
export const depotadd = spacetimedb.reducer(
  { post: t.string(), who: t.string(), k: t.u32(), n: t.i32() },
  (ctx, { post, who, k, n }) => {
    me(ctx);
    if (!['player', 'freighters', 'haulers'].includes(who) || k > 4 || post.length > 50) throw new SenderError('Bad deposit');
    const row = ctx.db.depot.post.find(post);
    const data: Record<string, number[]> = row ? JSON.parse(row.data) : { player: [0, 0, 0, 0, 0], freighters: [0, 0, 0, 0, 0], haulers: [0, 0, 0, 0, 0] };
    data[who][k] = Math.max(0, (data[who][k] || 0) + n);
    const json = JSON.stringify(data);
    if (row) ctx.db.depot.post.update({ post, data: json });
    else ctx.db.depot.insert({ post, data: json });
  }
);

// Freighters and haulers you own. They are remembered here and run while their owner is online.
export const buyfleet = spacetimedb.reducer(
  { kind: t.string(), k: t.u32(), sys: t.string(), post: t.u32() },
  (ctx, { kind, k, sys, post }) => {
    const p = me(ctx);
    if (!['f', 'h'].includes(kind) || k > 4 || post > 3 || sys.length > 40) throw new SenderError('Bad ship');
    let same = 0;
    for (const f of ctx.db.fleet.iter()) if (f.owner === p.nick && f.kind === kind && f.k === k) same++;
    if (same >= 3) throw new SenderError('Fleet limit reached'); // per player: 3 of each kind for each ore
    ctx.db.fleet.insert({ id: 0, owner: p.nick, kind, k, sys, post, earned: 0, trips: 0 });
  }
);

export const fleetearn = spacetimedb.reducer({ id: t.u32(), earned: t.f64(), trips: t.u32() }, (ctx, { id, earned, trips }) => {
  const p = me(ctx);
  const f = ctx.db.fleet.id.find(id);
  if (!f || f.owner !== p.nick || !fin(earned) || earned < f.earned) throw new SenderError('Not your ship');
  ctx.db.fleet.id.update({ ...f, earned, trips });
});
