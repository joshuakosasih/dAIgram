#!/usr/bin/env node
// The SQL schema reader: what migrations leave behind, drawn as an ER diagram, and merged into a diagram that already exists.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSchema, schemaDiagram, mergeSchema } from '../dist/core/sql-schema.js';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const read = (...sql) => readSchema(sql.map((text, i) => ({ name: `${String(i + 1).padStart(4, '0')}.sql`, sql: text })));
const table = (schema, name) => schema.tables.find(t => t.name === name);

await check('CREATE TABLE: columns with their types, keys, nullability, inline and table-level foreign keys, comments and quoted names', () => {
  const schema = read(`
    -- people
    CREATE TABLE public.users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "Email" text NOT NULL UNIQUE,   /* login */
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      nick character varying(40)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id bigint,
      user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      note text,
      CONSTRAINT orders_pk PRIMARY KEY (id),
      CONSTRAINT orders_note_len CHECK (length(note) < 100)
    );`);
  const users = table(schema, 'users');
  assert.deepEqual(users.columns.map(c => [c.name, c.type, c.notNull]), [['id', 'uuid', true], ['email', 'text', true], ['created_at', 'timestamptz', true], ['nick', 'varchar(40)', false]]);
  assert.deepEqual([users.primaryKey, users.uniques], [['id'], [['email']]]);
  const orders = table(schema, 'orders');
  assert.deepEqual([orders.primaryKey, orders.foreignKeys.map(f => [f.columns, f.table, f.target])], [['id'], [[['user_id'], 'users', ['id']]]]);
  assert.deepEqual(schema.warnings, []);
});

await check('ALTER TABLE: add, drop, rename and retype columns, set or drop not null, add constraints, rename and drop tables; later files win', () => {
  const schema = read(
    'CREATE TABLE a (id int PRIMARY KEY, x text, y text); CREATE TABLE b (id int PRIMARY KEY, a_id int); CREATE TABLE gone (id int);',
    `ALTER TABLE a ADD COLUMN IF NOT EXISTS z boolean NOT NULL DEFAULT false, DROP COLUMN y;
     ALTER TABLE a RENAME COLUMN x TO label;
     ALTER TABLE a ALTER COLUMN label TYPE varchar(80) USING label::varchar;
     ALTER TABLE a ALTER COLUMN label SET NOT NULL;
     ALTER TABLE b ADD CONSTRAINT b_a FOREIGN KEY (a_id) REFERENCES a (id);
     ALTER TABLE a ADD UNIQUE (label);
     DROP TABLE IF EXISTS gone CASCADE;`,
    'ALTER TABLE a RENAME TO alpha;'
  );
  assert.deepEqual(schema.tables.map(t => t.name), ['alpha', 'b']);
  assert.deepEqual(table(schema, 'alpha').columns.map(c => [c.name, c.type, c.notNull]), [['id', 'integer', true], ['label', 'varchar(80)', true], ['z', 'boolean', true]]);
  assert.deepEqual(table(schema, 'alpha').uniques, [['label']]);
  assert.deepEqual(table(schema, 'b').foreignKeys.map(f => f.table), ['alpha'], 'a foreign key follows a renamed table');
  assert.deepEqual(table(schema, 'alpha').sources, ['0001.sql', '0002.sql', '0003.sql']);
});

await check('unique indexes count (a partial one does not); other statements, function bodies and DML are skipped without a word', () => {
  const schema = read(`
    CREATE TABLE t (id int PRIMARY KEY, code text, name text, deleted boolean);
    CREATE UNIQUE INDEX t_code ON t (code);
    CREATE UNIQUE INDEX t_name ON t (name) WHERE NOT deleted;
    CREATE INDEX t_plain ON t (name);
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    INSERT INTO t VALUES (1, 'a; b', 'c');
    CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN ALTER TABLE t ADD COLUMN nope int; RETURN NEW; END; $$ LANGUAGE plpgsql;`);
  assert.deepEqual(table(schema, 't').uniques, [['code']]);
  assert.deepEqual(table(schema, 't').columns.map(c => c.name), ['id', 'code', 'name', 'deleted']);
  assert.deepEqual(schema.warnings, []);
});

await check('what cannot be read is said: a change to a table that was never created, and a column that does not parse', () => {
  const schema = read('ALTER TABLE ghost ADD COLUMN x int;', 'CREATE TABLE t (id int, @@@);');
  assert.match(schema.warnings.join('\n'), /ghost/);
  assert.match(schema.warnings.join('\n'), /column of t was not understood/);
});

await check('the diagram: a table per table, a row per column with PK, FK or UQ, an edge per foreign key with its cardinality, dashed when optional', () => {
  const { nodes, edges } = schemaDiagram(read(`
    CREATE TABLE users (id uuid PRIMARY KEY, email text UNIQUE);
    CREATE TABLE posts (id uuid PRIMARY KEY, author uuid NOT NULL REFERENCES users (id), editor uuid REFERENCES users (id));
    CREATE TABLE profiles (user_id uuid PRIMARY KEY REFERENCES users (id), bio text);
    CREATE TABLE tags (post_id uuid NOT NULL REFERENCES posts (id), tag text NOT NULL, PRIMARY KEY (post_id, tag));`));
  assert.deepEqual(nodes.find(n => n.id === 'users').rows, [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'email', value: 'text', marker: 'UQ' }]);
  assert.deepEqual(nodes.find(n => n.id === 'posts').rows.map(r => r.marker), ['PK', 'FK', 'FK']);
  const edge = (from, column) => edges.find(e => e.from === from && e.fromColumn === column);
  assert.deepEqual(edge('posts', 'author'), { from: 'posts', to: 'users', fromColumn: 'author', toColumn: 'id', cardinality: { from: 'zero-or-many', to: 'one' } });
  assert.deepEqual([edge('posts', 'editor').style, edge('posts', 'editor').cardinality.to], ['dashed', 'zero-or-one']);
  assert.equal(edge('profiles', 'user_id').cardinality.from, 'zero-or-one', 'a key of its own: at most one');
  assert.equal(edge('tags', 'post_id').cardinality.from, 'zero-or-many', 'part of a composite key: still many');
});

const spec = () => ({
  nodes: [{ id: 'users', label: 'users', kind: 'table', color: 'green', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] },
    { id: 'orders', label: 'orders', kind: 'table', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'user_id', value: 'uuid', marker: 'FK' }] },
    { id: 'old', label: 'old', kind: 'table', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] },
    { id: 'cache', label: 'cache', kind: 'box' }],
  edges: [{ from: 'orders', to: 'users', fromColumn: 'user_id', toColumn: 'id', cardinality: { from: 'zero-or-many', to: 'one' } }, { from: 'cache', to: 'users', label: 'reads' }, { from: 'old', to: 'users', fromColumn: 'id', toColumn: 'id' }],
  groups: [{ label: 'Database', nodes: ['users', 'orders', 'old'] }]
});

await check('merging: tables of the group follow the schema (columns and relationships changed, added and removed), what a person set stays, the rest is untouched', () => {
  const derived = schemaDiagram(read(`
    CREATE TABLE users (id uuid PRIMARY KEY, email text NOT NULL UNIQUE);
    CREATE TABLE orders (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users (id), total integer);
    CREATE TABLE invoices (id uuid PRIMARY KEY, order_id uuid REFERENCES orders (id));`));
  const { spec: merged, changes } = mergeSchema(spec(), derived, 'Database');
  assert.deepEqual(changes, ['Added the column users.email', 'Added the column orders.total', 'Removed the table old', 'Added the table invoices', 'Removed the relationship old.id>users.id', 'Added the relationship invoices.order_id>orders.id']);
  assert.deepEqual(merged.nodes.map(n => n.id), ['users', 'orders', 'cache', 'invoices']);
  assert.equal(merged.nodes.find(n => n.id === 'users').color, 'green', 'a colour a person chose stays');
  assert.deepEqual(merged.groups[0].nodes, ['users', 'orders', 'invoices'], 'a new table joins the group, a dropped one leaves it');
  assert.ok(merged.edges.some(e => e.from === 'cache' && e.label === 'reads'), 'an edge out of the group stays');
  assert.equal(merged.nodes.find(n => n.id === 'cache').kind, 'box', 'a node outside the group stays');
});

await check('nothing changed in the schema means no changes, and the same spec back; a group that is not there is an error', () => {
  const derived = schemaDiagram(read(`
    CREATE TABLE users (id uuid PRIMARY KEY);
    CREATE TABLE orders (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users (id));
    CREATE TABLE old (id uuid PRIMARY KEY);`));
  const base = spec();
  base.edges = base.edges.filter(e => e.from !== 'old');
  const first = mergeSchema(base, derived, 'Database');
  assert.deepEqual(first.changes, []);
  assert.deepEqual(first.spec, base);
  assert.throws(() => mergeSchema(base, derived, 'Nope'), /no group "Nope"/);
});

await check('the CLI reads files or folders and prints the diagram, or merges it into a spec (--into --group) without needing a canvas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sql-'));
  mkdirSync(join(dir, 'migrations'));
  writeFileSync(join(dir, 'migrations', '0002_b.sql'), 'ALTER TABLE users ADD COLUMN age int;');
  writeFileSync(join(dir, 'migrations', '0001_a.sql'), 'CREATE TABLE users (id uuid PRIMARY KEY);');
  writeFileSync(join(dir, 'diagram.json'), JSON.stringify({ nodes: [{ id: 'users', kind: 'table', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }], groups: [{ label: 'DB', nodes: ['users'] }] }));
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'bin.js');
  const run = (...args) => spawnSync('node', [bin, 'schema', ...args], { encoding: 'utf8', env: { ...process.env, DAIGRAM_NO_AUTOSTART: '1' } });
  const plain = run(join(dir, 'migrations'));
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(JSON.parse(plain.stdout).nodes[0].rows.map(r => r.name), ['id', 'age'], 'files in name order');
  const merged = run(join(dir, 'migrations'), '--into', join(dir, 'diagram.json'), '--group', 'DB');
  assert.equal(merged.status, 0, merged.stderr);
  const out = JSON.parse(merged.stdout);
  assert.deepEqual(out.changes, ['Added the column users.age']);
  assert.deepEqual(out.spec.nodes[0].rows.map(r => r.name), ['id', 'age']);
  assert.equal(run(join(dir, 'migrations'), '--into', join(dir, 'diagram.json')).status, 2, '--into needs --group');
});

const { spawn } = await import('node:child_process');
const { freePort } = await import('./lib/free-port.mjs');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'server.js')], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), EXPRESS_SERVER_URL: base, LOG_LEVEL: 'error' }, stdio: 'ignore' });
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await new Promise(r => setTimeout(r, 100)); }
  const post = (body) => fetch(`${base}/api/schema`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  await check('POST /api/schema returns the diagram of the files sent, or the merge into a spec with what changed; a bad request says why', async () => {
    const files = [{ name: '0001.sql', sql: 'CREATE TABLE users (id uuid PRIMARY KEY, age int);' }];
    const plain = await post({ files });
    assert.equal(plain.status, 200);
    assert.deepEqual(plain.body.nodes[0].rows.map(r => r.name), ['id', 'age']);
    const merged = await post({ files, into: { nodes: [{ id: 'users', kind: 'table', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }], groups: [{ label: 'DB', nodes: ['users'] }] }, group: 'DB' });
    assert.deepEqual(merged.body.changes, ['Added the column users.age']);
    assert.match((await post({ files, into: { nodes: [] } })).body.error, /into needs group/);
    assert.equal((await post({ files: [] })).status, 400);
    assert.match((await post({ files, into: { nodes: [] }, group: 'Nope' })).body.error, /no group "Nope"/);
  });
} finally {
  child.kill('SIGTERM');
}

process.exit(failed ? 1 : 0);
