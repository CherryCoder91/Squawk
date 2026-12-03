// Runs the Squawk migrations in PGlite (Postgres in WASM) with stand-ins for Supabase's
// auth/realtime schemas, then checks the RPCs and permissions. Usage: npm run test:sql
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const migration = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(dir, f), 'utf8'))
  .join('\n');
const db = new PGlite({ extensions: { pgcrypto } });

await db.exec(`
  create role anon nologin; create role authenticated nologin;
  create schema auth; create schema extensions; create schema realtime;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table realtime.messages (id serial primary key, topic text, extension text, payload jsonb);
  alter table realtime.messages enable row level security;
  create function realtime.topic() returns text language sql stable as
    $$ select current_setting('realtime.topic', true) $$;
  grant usage on schema public, auth, realtime to authenticated;
  grant execute on function auth.uid() to authenticated;
  grant execute on function realtime.topic() to authenticated;
  grant select, insert on realtime.messages to authenticated;
  grant usage on sequence realtime.messages_id_seq to authenticated;
  insert into auth.users values
    ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'), ('00000000-0000-0000-0000-00000000000c');
`);
await db.exec(migration);
console.log('migration applied');

const as = async (user, sql, params) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user}', false); set role authenticated;`);
  try {
    return { rows: (await db.query(sql, params)).rows };
  } catch (e) {
    return { error: e.message };
  } finally {
    await db.exec('reset role');
  }
};
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const C = '00000000-0000-0000-0000-00000000000c';
let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ' -> ' + JSON.stringify(detail)}`);
  if (!ok) failures++;
};

const created = await as(A, `select * from create_room('The Nest', 'polly123', 8)`);
const room = created.rows?.[0];
check('create_room returns room without hash', room && room.password_hash === null && room.is_private && room.kdf_salt, created);
const pub = (await as(A, `select * from create_room('Open Perch', null, 99)`)).rows?.[0];
check('public room clamps max_peers to 8', pub?.max_peers === 8 && pub?.kdf_salt === null, pub);

const list = await as(B, `select id, name, owner_id, is_private, kdf_salt, max_peers, created_at from rooms`);
check('rooms are discoverable', list.rows?.length === 2, list);
const hash = await as(B, `select password_hash from rooms`);
check('password_hash is not readable', !!hash.error, hash);
const direct = await as(B, `insert into rooms (name) values ('sneaky')`);
check('direct inserts are blocked', !!direct.error, direct);

const bad = await as(B, `select join_room($1, 'nope')`, [room.id]);
check('wrong password rejected', /invalid password/.test(bad.error ?? ''), bad);
const none = await as(B, `select join_room($1, null)`, [room.id]);
check('missing password rejected', /invalid password/.test(none.error ?? ''), none);
const good = await as(B, `select join_room($1, 'polly123') as ok`, [room.id]);
check('correct password accepted', good.rows?.[0]?.ok === true, good);
const again = await as(B, `select join_room($1, null) as ok`, [room.id]);
check('existing member can rejoin', again.rows?.[0]?.ok === true, again);
const pubJoin = await as(C, `select join_room($1, null) as ok`, [pub.id]);
check('public room needs no password', pubJoin.rows?.[0]?.ok === true, pubJoin);

const topic = async (user, t, sql) => {
  await db.exec(`select set_config('realtime.topic', '${t}', false)`);
  return as(user, sql);
};
const readB = await topic(B, `room:${room.id}`, `select public.is_room_member(realtime.topic()) as m`);
check('member may use room channel', readB.rows?.[0]?.m === true, readB);
const readC = await topic(C, `room:${room.id}`, `select public.is_room_member(realtime.topic()) as m`);
check('non-member may not use room channel', readC.rows?.[0]?.m === false, readC);
const sendC = await topic(C, `room:${room.id}`, `insert into realtime.messages (topic, extension) values ('room:${room.id}', 'broadcast')`);
check('non-member cannot broadcast to room', !!sendC.error, sendC);
const sendB = await topic(B, `room:${room.id}`, `insert into realtime.messages (topic, extension) values ('room:${room.id}', 'broadcast')`);
check('member can broadcast to room', !sendB.error, sendB);
const lobby = await topic(C, 'lobby', `insert into realtime.messages (topic, extension) values ('lobby', 'presence')`);
check('anyone signed in can use lobby', !lobby.error, lobby);

const delB = await as(B, `delete from rooms where id = $1 returning id`, [room.id]);
check('non-owner cannot delete', !delB.error && delB.rows.length === 0, delB);
const delA = await as(A, `delete from rooms where id = $1`, [room.id]);
const left = await as(A, `select count(*)::int as n from rooms where id = $1`, [room.id]);
check('owner can delete', !delA.error && left.rows?.[0]?.n === 0, { delA, left });

console.log(failures ? `RESULT: FAIL (${failures})` : 'RESULT: PASS');
process.exit(failures ? 1 : 0);

