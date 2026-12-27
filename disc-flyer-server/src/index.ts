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
    data: t.string(), // JSON {player:[5],freighters:[5],haulers:[5],miners:[5]}
  }
);

const fleet = table(
  { name: 'fleet', public: true },
  {
    id: t.u32().primaryKey().autoInc(),
    owner: t.string(),
    kind: t.string(), // 'm' asteroid miner, 'f' freighter, 'h' hauler, 'e' escort fighter
    k: t.u32(),
    sys: t.string(),
    post: t.u32(),
    planet: t.u32(), // a freighter's planet (index in its system); 0 for the others
    earned: t.f64(),
    trips: t.u32(),
  }
);

// Hull of a hauler or fighter (fleet id): 1 is undamaged. broken: too damaged to fly, waiting at its post for a repair.
const shiphp = table(
  { name: 'shiphp', public: true },
  {
    id: t.u32().primaryKey(),
    owner: t.string(),
    hp: t.f64(),
    broken: t.bool(),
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

// Asteroids are generated the same way by every player from a seed. Only rocks someone has hit get a row:
// `gen` counts how many times that rock slot has broken (each break makes a new rock), `dmg` is damage so far.
const rock = table(
  { name: 'rock', public: true },
  {
    id: t.string().primaryKey(), // "x,y,z|belt|n"
    sys: t.string(), // solar system key, so players can fetch only the systems they have loaded
    gen: t.u32(),
    dmg: t.f64(),
  }
);

// Merchant convoys. The online player nearest to one simulates it and writes `data`;
// everyone else draws it from here. Hits, kills, stock and trading pauses are kept by the server.
const npc = table(
  { name: 'npc', public: true },
  {
    id: t.string().primaryKey(), // "x,y,z~m"
    kind: t.string(), // 'm' merchant
    at: t.string(), // key of the solar system grid cell it is in now
    ctrl: t.string(), // name of the player simulating it
    ts: t.f64(), // server ms of the last state write
    data: t.string(), // JSON state written by the controller
    hp: t.f64(),
    hp0: t.f64(),
    dead: t.bool(),
    deadAt: t.f64(),
    killer: t.string(),
    kills: t.u32(), // goes up by one per kill, so the killer collects the loot exactly once
    stock: t.string(), // merchants: JSON ore they carry
    alert: t.f64(), // merchants: server ms until which they shoot back
    hold: t.f64(), // merchants: server ms until which they wait for a trading player
  }
);

// Pirate bosses: big flagships that turn up now and then in the empty space between solar systems. Everyone fights the
// same one; when it dies its bounty is split equally between every player who hit it. The nearest player simulates its flight.
const boss = table(
  { name: 'boss', public: true },
  {
    id: t.u32().primaryKey().autoInc(),
    tier: t.u32(), // ore tier 0-4: tougher and richer the higher
    x: t.f64(), y: t.f64(), z: t.f64(), // where it appeared; it stays near here
    hp: t.f64(),
    hp0: t.f64(),
    bounty: t.f64(),
    born: t.f64(), // server ms
    ctrl: t.string(),
    ts: t.f64(),
    data: t.string(), // JSON {p,q,s} written by the controller
    dead: t.bool(),
    deadAt: t.f64(),
    hitters: t.string(), // JSON {name: damage}
    paid: t.string(), // JSON [names that collected their share]
  }
);


// Patrol bosses: every solar system but home has one to five that patrol it. The game decides which (from the system's seed);
// the server keeps their hulls, who hit them, and brings a dead one back: one per system per day (a day is one orbit of the
// system's innermost planet, sent by the game), the longest dead first.
const pboss = table(
  { name: 'pboss', public: true },
  {
    id: t.string().primaryKey(), // "x,y,z~n"
    sys: t.string(), // solar system grid key
    tier: t.u32(),
    hp: t.f64(),
    hp0: t.f64(),
    bounty: t.f64(),
    dead: t.bool(),
    deadAt: t.f64(), // server ms
    born: t.f64(), // server ms of its last return (0 for the first one)
    ctrl: t.string(),
    ts: t.f64(),
    data: t.string(), // JSON {p,q,s,ag} written by the controller
    hitters: t.string(), // JSON {name: damage} since it last appeared
    paid: t.string(), // JSON [names that collected their share]
  }
);

// Swarms: five small raiders that fight as one boss and share one bounty, paid when the last of them falls. Those with a sys patrol
// that system (id "x,y,z~s0"); those with sys '' turned up in deep space (id "r<ms>"). One player simulates the whole swarm.
const swarm = table(
  { name: 'swarm', public: true },
  {
    id: t.string().primaryKey(),
    sys: t.string(),
    tier: t.u32(),
    x: t.f64(), y: t.f64(), z: t.f64(), // where a deep space one appeared
    hps: t.string(), // JSON [hull of each ship]
    hp0: t.f64(), // all hulls together, undamaged
    bounty: t.f64(),
    dead: t.bool(),
    deadAt: t.f64(),
    born: t.f64(),
    ctrl: t.string(),
    ts: t.f64(),
    data: t.string(), // JSON {p,q,s,ag} written by the controller
    hitters: t.string(),
    paid: t.string(),
  }
);

// When each player's current session began (server ms): set at sign-in, and again when they come back after a minute away.
const sess = table({ name: 'sess', public: true }, { nick: t.string().primaryKey(), since: t.f64() });

// Bounty contracts: now and then a big carrier waits in deep space and pays for clearing every boss (and the swarm) of one solar
// system. Whoever takes it, and everyone who hits one of its targets after that, shares the reward equally when the last one falls.
const contract = table(
  { name: 'contract', public: true },
  {
    id: t.u32().primaryKey().autoInc(),
    sys: t.string(), // the solar system to clear
    sname: t.string(),
    ship: t.string(), // the carrier's name
    x: t.f64(), y: t.f64(), z: t.f64(), // where the carrier waits
    reward: t.f64(),
    total: t.u32(), // targets at the start
    left: t.string(), // JSON [ids of the pirates still to destroy]
    born: t.f64(), // server ms
    by: t.string(), // who took it ('' while it is on offer)
    takenAt: t.f64(),
    crew: t.string(), // JSON [names that share the reward]
    doneAt: t.f64(), // 0 until the last target falls
    paid: t.string(), // JSON [names that collected their share]
  }
);

// Prestige: how many times a player has started over (0 iron to 4 void), and the systems they had dominated in earlier lives.
const prestige = table({ name: 'prestige', public: true }, { nick: t.string().primaryKey(), lvl: t.u32(), dom: t.u32() });

const spacetimedb = schema({ player, drill, depot, fleet, shiphp, invites, rock, npc, boss, pboss, swarm, sess, contract, prestige });
export default spacetimedb;

const nowMs = (ctx: { timestamp: { microsSinceUnixEpoch: bigint } }) => Number(ctx.timestamp.microsSinceUnixEpoch / 1000n);
const NAME_RE = /^[a-z0-9_-]{2,16}$/;
const ZERO5 = '[0,0,0,0,0]';

// Sign in: the first call from a new identity claims the name, later calls just reconnect that identity.
export const register = spacetimedb.reducer({ name: t.string() }, (ctx, { name }) => {
  const hex = ctx.sender.toHexString();
  const mine = ctx.db.player.owner.find(hex);
  if (mine) {
    startSession(ctx, mine.nick, nowMs(ctx));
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
type PbossRow = Infer<typeof pboss.rowType>;
type SwarmRow = Infer<typeof swarm.rowType>;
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
    const now = nowMs(ctx);
    if (now - p.seen > 60_000 || !ctx.db.sess.nick.find(p.nick)) startSession(ctx, p.nick, now);
    ctx.db.player.owner.update({ ...p, ...a, spawned: true, seen: now });
  }
);
function startSession(ctx: { db: any }, nick: string, now: number) {
  const row = { nick, since: now };
  if (ctx.db.sess.nick.find(nick)) ctx.db.sess.nick.update(row);
  else ctx.db.sess.insert(row);
}

// Five whole, non-negative counts: anything else (a broken number arrives as null) is stored as 0.
const counts = (json: string) => {
  let a: unknown;
  try { a = JSON.parse(json); } catch { a = null; }
  const l = Array.isArray(a) ? a : [];
  return JSON.stringify([0, 1, 2, 3, 4].map(k => { const v = Number(l[k]); return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0; }));
};

// Your progress: credits, cargo, drills in hand and laser upgrades.
export const savestate = spacetimedb.reducer(
  { credits: t.f64(), inv: t.string(), drills: t.string(), lasers: t.u32() },
  (ctx, a) => {
    const p = me(ctx);
    if (!fin(a.credits) || a.credits < 0 || a.inv.length > 200 || a.drills.length > 200) throw new SenderError('Bad state');
    ctx.db.player.owner.update({ ...p, credits: a.credits, inv: counts(a.inv), drills: counts(a.drills), lasers: a.lasers, seen: nowMs(ctx) });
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

// Mining drills live in the world: only the owner can collect.
const MAX_DRILLS = 5; // per player and planet: enough to fill a freighter every trip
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
    if (mineHere >= MAX_DRILLS) throw new SenderError('You already have ' + MAX_DRILLS + ' drills on this planet');
    // each ore's drills unlock with a freighter of the ore before it (iron drills are always allowed)
    if (a.k > 0 && !ownsFleet(ctx, p.nick, f => f.kind === 'f' && f.k === a.k - 1)) throw new SenderError('You need a freighter of the ore before this one first');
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
    if (!['player', 'freighters', 'haulers', 'miners'].includes(who) || k > 4 || post.length > 50) throw new SenderError('Bad deposit');
    const row = ctx.db.depot.post.find(post);
    const data: Record<string, number[]> = row ? JSON.parse(row.data) : {};
    if (!Array.isArray(data[who])) data[who] = [0, 0, 0, 0, 0];
    data[who][k] = Math.max(0, (data[who][k] || 0) + n);
    const json = JSON.stringify(data);
    if (row) ctx.db.depot.post.update({ post, data: json });
    else ctx.db.depot.insert({ post, data: json });
  }
);

type FleetRow = Infer<typeof fleet.rowType>;
function ownsFleet(ctx: { db: any }, nick: string, ok: (f: FleetRow) => boolean) {
  for (const f of ctx.db.fleet.iter() as Iterable<FleetRow>) if (f.owner === nick && ok(f)) return true;
  return false;
}

// Miners, freighters, haulers and escort fighters you own. They are remembered here and run while their owner is online.
// Miner: one of each ore per solar system; those above iron unlock with a freighter of the ore before.
// Freighter: one per planet, and only where you have a drill of its ore. Hauler: one of each ore per solar system,
// once you have a freighter of that ore there. Fighter: one for each hauler of its ore.
export const buyfleet = spacetimedb.reducer(
  { kind: t.string(), k: t.u32(), sys: t.string(), post: t.u32(), planet: t.u32() },
  (ctx, { kind, k, sys, post, planet }) => {
    const p = me(ctx);
    if (!['m', 'f', 'h', 'e'].includes(kind) || k > 4 || post > 3 || planet > 12 || sys.length > 40) throw new SenderError('Bad ship');
    if (kind === 'm') {
      if (k > 0 && !ownsFleet(ctx, p.nick, f => f.kind === 'f' && f.k === k - 1)) throw new SenderError('You need a freighter of the ore before this one first');
      if (ownsFleet(ctx, p.nick, f => f.kind === 'm' && f.k === k && f.sys === sys)) throw new SenderError('One miner of each ore per solar system');
    } else if (kind === 'f') {
      let drillHere = false;
      for (const d of ctx.db.drill.iter()) if (d.owner === p.nick && d.sys === sys && d.planet === planet && d.k === k) { drillHere = true; break; }
      if (!drillHere) throw new SenderError('Place a drill of that ore on the planet first');
      if (ownsFleet(ctx, p.nick, f => f.kind === 'f' && f.sys === sys && f.planet === planet)) throw new SenderError('That planet already has your freighter');
    } else if (kind === 'h') {
      if (!ownsFleet(ctx, p.nick, f => f.kind === 'f' && f.k === k && f.sys === sys)) throw new SenderError('Buy a freighter of that ore in this system first');
      if (ownsFleet(ctx, p.nick, f => f.kind === 'h' && f.k === k && f.sys === sys)) throw new SenderError('One hauler of each ore per solar system');
    } else {
      let fighters = 0, haul = 0;
      for (const f of ctx.db.fleet.iter()) if (f.owner === p.nick && f.k === k) { if (f.kind === 'e') fighters++; if (f.kind === 'h') haul++; }
      if (fighters >= haul) throw new SenderError('Each fighter escorts a hauler of its ore: buy that hauler first');
    }
    ctx.db.fleet.insert({ id: 0, owner: p.nick, kind, k, sys, post, planet: kind === 'f' ? planet : 0, earned: 0, trips: 0 });
  }
);

export const fleetearn = spacetimedb.reducer({ id: t.u32(), earned: t.f64(), trips: t.u32() }, (ctx, { id, earned, trips }) => {
  const p = me(ctx);
  const f = ctx.db.fleet.id.find(id);
  if (!f || f.owner !== p.nick || !fin(earned) || earned < f.earned) throw new SenderError('Not your ship');
  ctx.db.fleet.id.update({ ...f, earned, trips });
});

// Hull damage of your haulers and fighters, so a damaged ship is still damaged (or waiting for repair) next time.
export const shiphpset = spacetimedb.reducer({ id: t.u32(), hp: t.f64(), broken: t.bool() }, (ctx, { id, hp, broken }) => {
  const p = me(ctx);
  const f = ctx.db.fleet.id.find(id);
  if (!f || f.owner !== p.nick || !fin(hp)) throw new SenderError('Not your ship');
  const row = { id, owner: p.nick, hp: Math.max(0, Math.min(1, hp)), broken };
  if (ctx.db.shiphp.id.find(id)) ctx.db.shiphp.id.update(row);
  else ctx.db.shiphp.insert(row);
});

// ---- Shared asteroids ----
// A batch of hits: JSON [[id, sys, gen, dmg, hp0], ...]. Hits on an older generation are ignored (that rock already broke).
export const rockhits = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  me(ctx);
  if (data.length > 20000) throw new SenderError('Too much at once');
  const list = JSON.parse(data);
  if (!Array.isArray(list)) throw new SenderError('Bad hits');
  for (const h of list.slice(0, 200)) {
    if (!Array.isArray(h)) continue;
    const [id, sys, gen, dmg, hp0] = h;
    if (typeof id !== 'string' || typeof sys !== 'string' || id.length > 60 || sys.length > 40 || !id.startsWith(sys + '|')) continue;
    if (!fin(gen, dmg, hp0) || gen < 0 || dmg <= 0 || dmg > 1e5 || hp0 <= 0 || hp0 > 1e5) continue;
    const row = ctx.db.rock.id.find(id) ?? ctx.db.rock.insert({ id, sys, gen: 0, dmg: 0 });
    if (gen !== row.gen) continue;
    const total = row.dmg + dmg;
    if (total >= hp0 - 1e-6) ctx.db.rock.id.update({ ...row, gen: row.gen + 1, dmg: 0 });
    else ctx.db.rock.id.update({ ...row, dmg: total });
  }
});

// ---- Shared merchants ----
const NPC_ID = /^-?\d{1,3},-?\d{1,3},-?\d{1,3}~m$/;
const KEY = /^-?\d{1,4},-?\d{1,4},-?\d{1,4}$/;

// Create the ones a system should have, if nobody has yet. Existing ones are left alone (a merchant may be elsewhere),
// unless nobody has run one for a minute: then it starts over from the new state, so a convoy lost somewhere nobody
// goes comes home. Its kill count is kept, so nobody collects loot for an old kill again.
// JSON [[id, at, data, hp0, stock], ...]
export const npcspawn = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 40000) throw new SenderError('Too much at once');
  const list = JSON.parse(data);
  if (!Array.isArray(list)) throw new SenderError('Bad spawn');
  const now = nowMs(ctx);
  const old: string[] = []; // the AI miners of earlier versions are gone from the game: players buy their own now
  for (const r of ctx.db.npc.iter()) if (r.kind === 'b') old.push(r.id);
  for (const id of old) ctx.db.npc.id.delete(id);
  for (const n of list.slice(0, 40)) {
    if (!Array.isArray(n)) continue;
    const [id, at, d, hp0, stock] = n;
    if (typeof id !== 'string' || !NPC_ID.test(id) || typeof at !== 'string' || !KEY.test(at)) continue;
    if (typeof d !== 'string' || d.length > 1500 || typeof stock !== 'string' || stock.length > 200 || !fin(hp0) || hp0 <= 0 || hp0 > 1000) continue;
    const fresh = { at, ctrl: p.nick, ts: now, data: d, hp: hp0, hp0, dead: false, deadAt: 0, stock, alert: 0, hold: 0 };
    const old = ctx.db.npc.id.find(id);
    if (old) {
      if (now - old.ts > 60_000) ctx.db.npc.id.update({ ...old, ...fresh });
      continue;
    }
    ctx.db.npc.insert({ id, kind: 'm', killer: '', kills: 0, ...fresh });
  }
});

// The controller's state for the ones it simulates. JSON [[id, at, data, revive, stock|null], ...].
// revive brings a dead one back once its respawn time has passed; stock is sent when a merchant reloads.
export const npcsync = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 60000) throw new SenderError('Too much at once');
  const list = JSON.parse(data);
  if (!Array.isArray(list)) throw new SenderError('Bad sync');
  const now = nowMs(ctx);
  for (const n of list.slice(0, 60)) {
    if (!Array.isArray(n)) continue;
    const [id, at, d, revive, stock] = n;
    if (typeof id !== 'string' || typeof at !== 'string' || !KEY.test(at) || typeof d !== 'string' || d.length > 1500) continue;
    const row = ctx.db.npc.id.find(id);
    if (!row || row.ctrl !== p.nick) continue; // only the player running it may move it; others ask with npcclaim
    const next = { ...row, ts: now, at, data: d };
    if (revive && row.dead && now - row.deadAt >= 55_000) {
      next.dead = false; next.hp = row.hp0; next.alert = 0; next.hold = 0;
    }
    if (typeof stock === 'string' && stock.length <= 200) next.stock = stock;
    ctx.db.npc.id.update(next);
  }
});

// Ask to run some of them: JSON [id, ...]. Granted when nobody is running it (no update for 5 s, or its pilot went
// offline) or when the asker is clearly nearer than its pilot, measured here so every player gets the same answer.
const NPC_TAKE = 1500;
export const npcclaim = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 5000) throw new SenderError('Too much at once');
  const list = JSON.parse(data);
  if (!Array.isArray(list)) throw new SenderError('Bad claim');
  const now = nowMs(ctx);
  for (const id of list.slice(0, 60)) {
    if (typeof id !== 'string') continue;
    const row = ctx.db.npc.id.find(id);
    if (!row || row.ctrl === p.nick) continue;
    let grant = now - row.ts > 5_000;
    if (!grant) {
      const c = ctx.db.player.nick.find(row.ctrl);
      if (!c || now - c.seen > 12_000) grant = true;
      else {
        let at: number[] | null = null;
        try { const d = JSON.parse(row.data); if (Array.isArray(d.p) && d.p.length === 3 && fin(d.p[0], d.p[1], d.p[2])) at = d.p; } catch { at = null; }
        if (at) {
          const dist = (q: PlayerRow) => Math.hypot(q.px - at![0], q.py - at![1], q.pz - at![2]);
          grant = dist(p) + NPC_TAKE < dist(c);
        }
      }
    }
    if (grant) ctx.db.npc.id.update({ ...row, ctrl: p.nick, ts: now });
  }
});

// Shots that hit them: JSON [[id, dmg], ...]. The shot that finishes one makes the shooter its killer.
export const npchits = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 5000) throw new SenderError('Too much at once');
  const list = JSON.parse(data);
  if (!Array.isArray(list)) throw new SenderError('Bad hits');
  const now = nowMs(ctx);
  for (const h of list.slice(0, 50)) {
    if (!Array.isArray(h)) continue;
    const [id, dmg] = h;
    if (typeof id !== 'string' || !fin(dmg) || dmg <= 0 || dmg > 500) continue;
    const row = ctx.db.npc.id.find(id);
    if (!row || row.dead) continue;
    const hp = row.hp - dmg;
    const next = { ...row, hp, alert: now + 14_000, hold: 0 };
    if (hp <= 0) { next.hp = 0; next.dead = true; next.deadAt = now; next.killer = p.nick; next.kills = row.kills + 1; }
    ctx.db.npc.id.update(next);
  }
});

// Buying from or selling to a merchant changes what it carries, for everyone.
export const npctrade = spacetimedb.reducer({ id: t.string(), k: t.u32(), n: t.i32() }, (ctx, { id, k, n }) => {
  me(ctx);
  const row = ctx.db.npc.id.find(id);
  if (!row || row.kind !== 'm' || row.dead || k > 4) throw new SenderError('No such merchant');
  let st: number[];
  try { st = JSON.parse(row.stock); } catch { st = [0, 0, 0, 0, 0]; }
  if (!Array.isArray(st) || st.length !== 5) st = [0, 0, 0, 0, 0];
  st[k] = Math.max(0, Math.round((+st[k] || 0) + n));
  ctx.db.npc.id.update({ ...row, stock: JSON.stringify(st) });
});

// A player trading with a merchant asks it to wait a few more seconds.
export const npchold = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  me(ctx);
  const row = ctx.db.npc.id.find(id);
  if (!row || row.kind !== 'm' || row.dead) return;
  if (nowMs(ctx) < row.alert) return; // an attacked convoy won't stop for anyone
  ctx.db.npc.id.update({ ...row, hold: nowMs(ctx) + 4_000 });
});

// ---- Pirate bosses ----
const BOSS_GAP = 3 * 60_000, BOSS_LIFE = 15 * 60_000, BOSS_KEEP = 30 * 60_000, BOSS_MAX = 3;
const bossHp = (tier: number) => 1200 + 600 * tier;
const bossBounty = (tier: number) => [4000, 8000, 15000, 28000, 50000][tier]; // about what that tier's guns and rockets cost (same list in the game)
const parseObj = (s: string): Record<string, number> => { try { const o = JSON.parse(s); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const parseList = (s: string): string[] => { try { const o = JSON.parse(s); return Array.isArray(o) ? o.filter(x => typeof x === 'string') : []; } catch { return []; } };
function bossTidy(ctx: { db: any }, now: number) { // old wrecks and bosses nobody beat in time are cleared away
  const gone: number[] = [];
  for (const b of ctx.db.boss.iter()) if (b.dead ? now - b.deadAt > BOSS_KEEP : now - b.born > BOSS_LIFE) gone.push(b.id);
  for (const id of gone) ctx.db.boss.id.delete(id);
}

// A player out between the systems asks for one to appear. The client decides it is outside any solar system;
// the server keeps them rare: one at a time near a spot, at most BOSS_MAX at once, and a gap between appearances.
export const bossspawn = spacetimedb.reducer(
  { tier: t.u32(), x: t.f64(), y: t.f64(), z: t.f64(), data: t.string() },
  (ctx, a) => {
    const p = me(ctx);
    if (a.tier > 4 || !fin(a.x, a.y, a.z) || a.data.length > 400) throw new SenderError('Bad boss');
    const now = nowMs(ctx);
    bossTidy(ctx, now);
    let alive = 0, last = 0;
    for (const b of ctx.db.boss.iter()) {
      last = Math.max(last, b.born);
      if (!b.dead) { alive++; if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 20_000) return; }
    }
    if (alive >= BOSS_MAX || now - last < BOSS_GAP) return;
    const hp0 = bossHp(a.tier);
    ctx.db.boss.insert({
      id: 0, tier: a.tier, x: a.x, y: a.y, z: a.z, hp: hp0, hp0, bounty: bossBounty(a.tier), born: now,
      ctrl: p.nick, ts: now, data: a.data, dead: false, deadAt: 0, hitters: '{}', paid: '[]',
    });
  }
);

// The player simulating it writes where it is.
export const bosssync = spacetimedb.reducer({ id: t.u32(), data: t.string() }, (ctx, { id, data }) => {
  const p = me(ctx);
  const b = ctx.db.boss.id.find(id);
  if (!b || b.ctrl !== p.nick || b.dead || data.length > 400) return;
  ctx.db.boss.id.update({ ...b, data, ts: nowMs(ctx) });
});

// Take over its flight when nobody is running it, its pilot went offline, or the asker is clearly nearer.
export const bossclaim = spacetimedb.reducer({ id: t.u32() }, (ctx, { id }) => {
  const p = me(ctx);
  const b = ctx.db.boss.id.find(id);
  if (!b || b.dead || b.ctrl === p.nick) return;
  const now = nowMs(ctx);
  let grant = now - b.ts > 5_000;
  if (!grant) {
    const c = ctx.db.player.nick.find(b.ctrl);
    if (!c || now - c.seen > 12_000) grant = true;
    else {
      let at: number[] | null = null;
      try { const d = JSON.parse(b.data); if (Array.isArray(d.p) && d.p.length === 3 && fin(d.p[0], d.p[1], d.p[2])) at = d.p; } catch { at = null; }
      if (at) { const dist = (q: PlayerRow) => Math.hypot(q.px - at![0], q.py - at![1], q.pz - at![2]); grant = dist(p) + 1500 < dist(c); }
    }
  }
  if (grant) ctx.db.boss.id.update({ ...b, ctrl: p.nick, ts: now });
});

// Shots that hit it: JSON [[id, dmg], ...]. Every player who hits it is on the bounty list.
export const bosshits = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 2000) throw new SenderError('Too much at once');
  let list: unknown;
  try { list = JSON.parse(data); } catch { throw new SenderError('Bad hits'); }
  if (!Array.isArray(list)) throw new SenderError('Bad hits');
  const now = nowMs(ctx);
  for (const h of list.slice(0, 10)) {
    if (!Array.isArray(h)) continue;
    const [id, dmg] = h;
    if (typeof id !== 'number' || !fin(dmg) || dmg <= 0 || dmg > 400) continue;
    const b = ctx.db.boss.id.find(id);
    if (!b || b.dead) continue;
    const hitters = parseObj(b.hitters);
    hitters[p.nick] = (Number(hitters[p.nick]) || 0) + dmg;
    const hp = b.hp - dmg;
    ctx.db.boss.id.update({ ...b, hp: Math.max(0, hp), hitters: JSON.stringify(hitters), dead: hp <= 0, deadAt: hp <= 0 ? now : 0 });
  }
});

// Mark your share of a dead boss's bounty as collected (the game adds the credits), so it is paid once.
export const bosspaid = spacetimedb.reducer({ id: t.u32() }, (ctx, { id }) => {
  const p = me(ctx);
  const b = ctx.db.boss.id.find(id);
  if (!b || !b.dead || !(p.nick in parseObj(b.hitters))) return;
  const paid = parseList(b.paid);
  if (!paid.includes(p.nick)) { paid.push(p.nick); ctx.db.boss.id.update({ ...b, paid: JSON.stringify(paid) }); }
});

// ---- patrol bosses ----
const SYS_RE = /^-?\d{1,4},-?\d{1,4},-?\d{1,4}$/;
// Make sure a system's patrol bosses exist, then bring back at most one dead one if a day has passed since it died and
// since the last one came back there. list: JSON [[n, tier], ...]; day: ms.
export const pbossensure = spacetimedb.reducer({ sys: t.string(), list: t.string(), day: t.f64() }, (ctx, a) => {
  me(ctx);
  if (!SYS_RE.test(a.sys) || a.sys === '0,0,0' || a.list.length > 200 || !fin(a.day)) throw new SenderError('Bad bosses');
  let list: unknown;
  try { list = JSON.parse(a.list); } catch { throw new SenderError('Bad bosses'); }
  if (!Array.isArray(list)) throw new SenderError('Bad bosses');
  const now = nowMs(ctx), day = Math.min(6 * 3600_000, Math.max(5 * 60_000, a.day));
  for (const e of list.slice(0, 5)) {
    if (!Array.isArray(e)) continue;
    const [n, tier] = e;
    if (typeof n !== 'number' || typeof tier !== 'number' || n < 0 || n > 4 || n % 1 || tier < 0 || tier > 4 || tier % 1) continue;
    const id = a.sys + '~' + n;
    const old = ctx.db.pboss.id.find(id);
    if (old) { // made before bounties changed: a living one gets today's bounty
      if (!old.dead && old.bounty !== bossBounty(old.tier)) ctx.db.pboss.id.update({ ...old, bounty: bossBounty(old.tier) });
      continue;
    }
    const hp0 = bossHp(tier);
    ctx.db.pboss.insert({ id, sys: a.sys, tier, hp: hp0, hp0, bounty: bossBounty(tier), dead: false, deadAt: 0, born: 0, ctrl: '', ts: 0, data: '', hitters: '{}', paid: '[]' });
  }
  bringBack(ctx, a.sys, now, day);
});

// At most one of a system's patrols, boss or swarm, returns each day: the one that has been gone longest.
function bringBack(ctx: { db: any }, sys: string, now: number, day: number) {
  let last = 0, boss: PbossRow | null = null, sw: SwarmRow | null = null;
  for (const b of ctx.db.pboss.iter() as Iterable<PbossRow>) {
    if (b.sys !== sys) continue;
    last = Math.max(last, b.born);
    if (b.dead && now - b.deadAt >= day && (!boss || b.deadAt < boss.deadAt)) boss = b;
  }
  for (const b of ctx.db.swarm.iter() as Iterable<SwarmRow>) {
    if (b.sys !== sys) continue;
    last = Math.max(last, b.born);
    if (b.dead && now - b.deadAt >= day && (!sw || b.deadAt < sw.deadAt)) sw = b;
  }
  if (now - last < day) return;
  const fresh = { dead: false, deadAt: 0, born: now, ctrl: '', ts: 0, data: '', hitters: '{}', paid: '[]' };
  if (sw && (!boss || sw.deadAt < boss.deadAt)) ctx.db.swarm.id.update({ ...sw, ...fresh, ...swarmHull(sw.tier), bounty: swarmBounty(sw.tier) });
  else if (boss) ctx.db.pboss.id.update({ ...boss, ...fresh, hp: boss.hp0, bounty: bossBounty(boss.tier) });
}

export const pbosssync = spacetimedb.reducer({ id: t.string(), data: t.string() }, (ctx, { id, data }) => {
  const p = me(ctx);
  const b = ctx.db.pboss.id.find(id);
  if (!b || b.ctrl !== p.nick || b.dead || data.length > 400) return;
  ctx.db.pboss.id.update({ ...b, data, ts: nowMs(ctx) });
});

// Take over its flight when nobody is running it, its pilot went offline, or the asker is clearly nearer.
export const pbossclaim = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  const p = me(ctx);
  const b = ctx.db.pboss.id.find(id);
  if (!b || b.dead || b.ctrl === p.nick) return;
  const now = nowMs(ctx);
  let grant = !b.ctrl || now - b.ts > 5_000;
  if (!grant) {
    const c = ctx.db.player.nick.find(b.ctrl);
    if (!c || now - c.seen > 12_000) grant = true;
    else {
      let at: number[] | null = null;
      try { const d = JSON.parse(b.data); if (Array.isArray(d.p) && d.p.length === 3 && fin(d.p[0], d.p[1], d.p[2])) at = d.p; } catch { at = null; }
      if (at) { const dist = (q: PlayerRow) => Math.hypot(q.px - at![0], q.py - at![1], q.pz - at![2]); grant = dist(p) + 1500 < dist(c); }
    }
  }
  if (grant) ctx.db.pboss.id.update({ ...b, ctrl: p.nick, ts: now });
});

// Shots that hit them: JSON [[id, dmg], ...]. Every player who hits one is on its bounty list.
export const pbosshits = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 2000) throw new SenderError('Too much at once');
  let list: unknown;
  try { list = JSON.parse(data); } catch { throw new SenderError('Bad hits'); }
  if (!Array.isArray(list)) throw new SenderError('Bad hits');
  const now = nowMs(ctx);
  for (const h of list.slice(0, 10)) {
    if (!Array.isArray(h)) continue;
    const [id, dmg] = h;
    if (typeof id !== 'string' || !fin(dmg) || dmg <= 0 || dmg > 400) continue;
    const b = ctx.db.pboss.id.find(id);
    if (!b || b.dead) continue;
    const hitters = parseObj(b.hitters);
    hitters[p.nick] = (Number(hitters[p.nick]) || 0) + dmg;
    const hp = b.hp - dmg;
    ctx.db.pboss.id.update({ ...b, hp: Math.max(0, hp), hitters: JSON.stringify(hitters), dead: hp <= 0, deadAt: hp <= 0 ? now : 0 });
    contractHit(ctx, b.sys, id, p.nick, hp <= 0, now);
  }
});

export const pbosspaid = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  const p = me(ctx);
  const b = ctx.db.pboss.id.find(id);
  if (!b || !b.dead || !(p.nick in parseObj(b.hitters))) return;
  const paid = parseList(b.paid);
  if (!paid.includes(p.nick)) { paid.push(p.nick); ctx.db.pboss.id.update({ ...b, paid: JSON.stringify(paid) }); }
});

// ---- swarms ----
const SWARM_N = 5, SWARM_MAX = 2;
const swarmHp = (tier: number) => 260 + 120 * tier; // each ship (same numbers in the game)
const swarmBounty = (tier: number) => [5000, 10000, 18000, 33000, 60000][tier]; // for the whole swarm
const swarmHull = (tier: number) => ({ hps: JSON.stringify(Array(SWARM_N).fill(swarmHp(tier))), hp0: SWARM_N * swarmHp(tier) });
const swarmNew = (tier: number) => ({ tier, ...swarmHull(tier), bounty: swarmBounty(tier), dead: false, deadAt: 0, hitters: '{}', paid: '[]' });

// Make sure a system's patrolling swarm exists (the game picks its tier from the system's seed), then bring one patrol back if it is time.
export const swarmensure = spacetimedb.reducer({ sys: t.string(), tier: t.u32(), day: t.f64() }, (ctx, a) => {
  me(ctx);
  if (!SYS_RE.test(a.sys) || a.sys === '0,0,0' || a.tier > 4 || !fin(a.day)) throw new SenderError('Bad swarm');
  const id = a.sys + '~s0';
  if (!ctx.db.swarm.id.find(id)) ctx.db.swarm.insert({ id, sys: a.sys, x: 0, y: 0, z: 0, ...swarmNew(a.tier), born: 0, ctrl: '', ts: 0, data: '' });
  bringBack(ctx, a.sys, nowMs(ctx), Math.min(6 * 3600_000, Math.max(5 * 60_000, a.day)));
});

// One turns up in deep space, alone or beside a boss: kept rare like the bosses.
export const swarmspawn = spacetimedb.reducer(
  { tier: t.u32(), x: t.f64(), y: t.f64(), z: t.f64(), data: t.string() },
  (ctx, a) => {
    const p = me(ctx);
    if (a.tier > 4 || !fin(a.x, a.y, a.z) || a.data.length > 400) throw new SenderError('Bad swarm');
    const now = nowMs(ctx), gone: string[] = [];
    let alive = 0, last = 0;
    for (const b of ctx.db.swarm.iter()) {
      if (b.sys) continue;
      if (b.dead ? now - b.deadAt > BOSS_KEEP : now - b.born > BOSS_LIFE) { gone.push(b.id); continue; }
      last = Math.max(last, b.born);
      if (!b.dead) { alive++; if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 20_000) return; }
    }
    for (const id of gone) ctx.db.swarm.id.delete(id);
    if (alive >= SWARM_MAX || now - last < BOSS_GAP) return;
    ctx.db.swarm.insert({ id: 'r' + Math.floor(now), sys: '', x: a.x, y: a.y, z: a.z, ...swarmNew(a.tier), born: now, ctrl: p.nick, ts: now, data: a.data });
  }
);

export const swarmsync = spacetimedb.reducer({ id: t.string(), data: t.string() }, (ctx, { id, data }) => {
  const p = me(ctx);
  const b = ctx.db.swarm.id.find(id);
  if (!b || b.ctrl !== p.nick || b.dead || data.length > 400) return;
  ctx.db.swarm.id.update({ ...b, data, ts: nowMs(ctx) });
});

// Take over its flight when nobody is running it, its pilot went offline, or the asker is clearly nearer.
export const swarmclaim = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  const p = me(ctx);
  const b = ctx.db.swarm.id.find(id);
  if (!b || b.dead || b.ctrl === p.nick) return;
  const now = nowMs(ctx);
  let grant = !b.ctrl || now - b.ts > 5_000;
  if (!grant) {
    const c = ctx.db.player.nick.find(b.ctrl);
    if (!c || now - c.seen > 12_000) grant = true;
    else {
      let at: number[] | null = null;
      try { const d = JSON.parse(b.data); if (Array.isArray(d.p) && d.p.length === 3 && fin(d.p[0], d.p[1], d.p[2])) at = d.p; } catch { at = null; }
      if (at) { const dist = (q: PlayerRow) => Math.hypot(q.px - at![0], q.py - at![1], q.pz - at![2]); grant = dist(p) + 1500 < dist(c); }
    }
  }
  if (grant) ctx.db.swarm.id.update({ ...b, ctrl: p.nick, ts: now });
});

// Shots that hit its ships: JSON [[id, ship, dmg], ...]. Everyone who hits any of them is on the bounty list.
export const swarmhits = spacetimedb.reducer({ data: t.string() }, (ctx, { data }) => {
  const p = me(ctx);
  if (data.length > 2000) throw new SenderError('Too much at once');
  let list: unknown;
  try { list = JSON.parse(data); } catch { throw new SenderError('Bad hits'); }
  if (!Array.isArray(list)) throw new SenderError('Bad hits');
  const now = nowMs(ctx);
  for (const h of list.slice(0, 20)) {
    if (!Array.isArray(h)) continue;
    const [id, n, dmg] = h;
    if (typeof id !== 'string' || typeof n !== 'number' || n < 0 || n >= SWARM_N || n % 1 || !fin(dmg) || dmg <= 0 || dmg > 400) continue;
    const b = ctx.db.swarm.id.find(id);
    if (!b || b.dead) continue;
    const hps = JSON.parse(b.hps) as number[];
    if (!(hps[n] > 0)) continue;
    hps[n] = Math.max(0, Math.round((hps[n] - dmg) * 10) / 10);
    const hitters = parseObj(b.hitters), dead = hps.every(x => x <= 0);
    hitters[p.nick] = (Number(hitters[p.nick]) || 0) + dmg;
    ctx.db.swarm.id.update({ ...b, hps: JSON.stringify(hps), hitters: JSON.stringify(hitters), dead, deadAt: dead ? now : 0 });
    if (b.sys) contractHit(ctx, b.sys, id, p.nick, dead, now);
  }
});

export const swarmpaid = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  const p = me(ctx);
  const b = ctx.db.swarm.id.find(id);
  if (!b || !b.dead || !(p.nick in parseObj(b.hitters))) return;
  const paid = parseList(b.paid);
  if (!paid.includes(p.nick)) { paid.push(p.nick); ctx.db.swarm.id.update({ ...b, paid: JSON.stringify(paid) }); }
});

// ---- bounty contracts ----
const CT_OPEN = 20 * 60_000, CT_LIFE = 3 * 3600_000, CT_KEEP = 24 * 3600_000, CT_GAP = 4 * 60_000, CT_MAX = 3;
type ContractRow = Infer<typeof contract.rowType>;
const ctReward = (bounties: number) => Math.max(8000, Math.round(bounties * 0.75 / 500) * 500); // on top of each pirate's own bounty (same rule in the game)
const targetDead = (ctx: { db: any }, id: string) => !!(id.endsWith('~s0') ? ctx.db.swarm.id.find(id) : ctx.db.pboss.id.find(id))?.dead;
function contractTidy(ctx: { db: any }, now: number) {
  const gone: number[] = [];
  for (const c of ctx.db.contract.iter() as Iterable<ContractRow>)
    if (c.doneAt ? now - c.doneAt > CT_KEEP : c.by ? now - c.takenAt > CT_LIFE : now - c.born > CT_OPEN) gone.push(c.id);
  for (const id of gone) ctx.db.contract.id.delete(id);
}
// Someone hit one of a system's pirates: with a contract on that system they share its reward, and a kill counts toward it.
function contractHit(ctx: { db: any }, sys: string, id: string, nick: string, dead: boolean, now: number) {
  for (const c of Array.from(ctx.db.contract.iter() as Iterable<ContractRow>)) {
    if (c.sys !== sys || !c.by || c.doneAt) continue;
    const left = parseList(c.left), crew = parseList(c.crew);
    if (!left.includes(id)) continue;
    if (crew.includes(nick) && !dead) continue;
    if (!crew.includes(nick)) crew.push(nick);
    const rest = dead ? left.filter(x => x !== id) : left;
    ctx.db.contract.id.update({ ...c, crew: JSON.stringify(crew), left: JSON.stringify(rest), doneAt: rest.length ? 0 : now });
  }
}

// A player out between the systems asks for a carrier to appear. The game picks the system and sends its pirates, JSON [[n, tier], ...]
// with n 0-4 or 's0'. Kept rare; every target must be alive, and a system has one contract at a time.
export const contractspawn = spacetimedb.reducer(
  { sys: t.string(), sname: t.string(), ship: t.string(), x: t.f64(), y: t.f64(), z: t.f64(), list: t.string() },
  (ctx, a) => {
    me(ctx);
    if (!SYS_RE.test(a.sys) || a.sys === '0,0,0' || a.sname.length > 30 || a.ship.length > 40 || !fin(a.x, a.y, a.z) || a.list.length > 200) throw new SenderError('Bad contract');
    let list: unknown;
    try { list = JSON.parse(a.list); } catch { throw new SenderError('Bad contract'); }
    if (!Array.isArray(list)) throw new SenderError('Bad contract');
    const now = nowMs(ctx), ids: string[] = [];
    contractTidy(ctx, now);
    let open = 0, last = 0;
    for (const c of ctx.db.contract.iter()) {
      last = Math.max(last, c.born);
      if (c.sys === a.sys && !c.doneAt) return;
      if (!c.by) { open++; if (Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z) < 30_000) return; }
    }
    if (open >= CT_MAX || now - last < CT_GAP) return;
    let sum = 0;
    for (const e of list.slice(0, 6)) {
      if (!Array.isArray(e)) continue;
      const [n, tier] = e;
      if (!(n === 's0' || (typeof n === 'number' && n >= 0 && n <= 4 && n % 1 === 0)) || typeof tier !== 'number' || tier < 0 || tier > 4 || tier % 1) continue;
      const id = a.sys + '~' + n;
      if (ids.includes(id)) continue;
      if (targetDead(ctx, id)) return;
      ids.push(id); sum += n === 's0' ? swarmBounty(tier) : bossBounty(tier);
    }
    if (!ids.length) return;
    ctx.db.contract.insert({
      id: 0, sys: a.sys, sname: a.sname, ship: a.ship, x: a.x, y: a.y, z: a.z, reward: ctReward(sum), total: ids.length, left: JSON.stringify(ids),
      born: now, by: '', takenAt: 0, crew: '[]', doneAt: 0, paid: '[]',
    });
  }
);

// Take the contract. One at a time per player; targets that fell while it was on offer are already struck off.
export const contracttake = spacetimedb.reducer({ id: t.u32() }, (ctx, { id }) => {
  const p = me(ctx), now = nowMs(ctx);
  contractTidy(ctx, now);
  const c = ctx.db.contract.id.find(id);
  if (!c || c.doneAt) throw new SenderError('That contract is gone');
  if (c.by) throw new SenderError(c.by + ' already took it: hit any of its targets to share the reward');
  for (const o of ctx.db.contract.iter()) if (o.by === p.nick && !o.doneAt) throw new SenderError('Finish your other contract first');
  const left = parseList(c.left).filter(x => !targetDead(ctx, x));
  if (!left.length) { ctx.db.contract.id.delete(id); throw new SenderError('Someone has just cleared that system'); }
  ctx.db.contract.id.update({ ...c, by: p.nick, takenAt: now, left: JSON.stringify(left), crew: JSON.stringify([p.nick]) });
});

export const contractpaid = spacetimedb.reducer({ id: t.u32() }, (ctx, { id }) => {
  const p = me(ctx);
  const c = ctx.db.contract.id.find(id);
  if (!c || !c.doneAt || !parseList(c.crew).includes(p.nick)) return;
  const paid = parseList(c.paid);
  if (!paid.includes(p.nick)) { paid.push(p.nick); ctx.db.contract.id.update({ ...c, paid: JSON.stringify(paid) }); }
});

// ---- prestige ----
const PRESTIGE_COST = [1_560_000, 4_680_000, 14_040_000, 39_000_000]; // iron to copper, copper to gold, gold to crystal, crystal to void (same list in the game)
// Start over one rank higher: credits, cargo, upgrades, drills and the whole fleet go; dom, the systems dominated in this life, is
// added to the total that is kept. All in one step, so nothing is ever half reset.
export const doprestige = spacetimedb.reducer({ lvl: t.u32(), dom: t.u32() }, (ctx, { lvl, dom }) => {
  const p = me(ctx);
  const row = ctx.db.prestige.nick.find(p.nick), now = row ? row.lvl : 0;
  if (now !== lvl) throw new SenderError('Already done');
  if (now >= PRESTIGE_COST.length) throw new SenderError('You are at the highest rank');
  if (p.credits < PRESTIGE_COST[now]) throw new SenderError('Not enough credits');
  const drills: number[] = [], ships: number[] = [];
  for (const d of ctx.db.drill.iter()) if (d.owner === p.nick) drills.push(d.id);
  for (const id of drills) ctx.db.drill.id.delete(id);
  for (const f of ctx.db.fleet.iter()) if (f.owner === p.nick) ships.push(f.id);
  for (const id of ships) { ctx.db.fleet.id.delete(id); ctx.db.shiphp.id.delete(id); }
  ctx.db.player.owner.update({ ...p, credits: 0, inv: ZERO5, drills: ZERO5, lasers: 1, seen: nowMs(ctx) });
  const next = { nick: p.nick, lvl: now + 1, dom: (row ? row.dom : 0) + Math.min(dom, 1000) };
  if (row) ctx.db.prestige.nick.update(next); else ctx.db.prestige.insert(next);
});
