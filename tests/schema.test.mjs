/**
 * This SDK against the API's own definition of a session.
 *
 * `schema/realtime-session.schema.json` is a copy of the JSON Schema the API
 * is built from, and the API's repository checks that the copy is still
 * identical to it. These tests hold the SDK to the copy: every public field is
 * declared in `src/index.d.ts`, nothing internal is offered, and the enums,
 * ranges and defaults the declarations and the README state are the API's own.
 *
 * Types do not exist at runtime, so the declarations are read as text.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { PCM_SAMPLE_RATE, PCM_SAMPLE_RATES } from '../src/index.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SCHEMA = JSON.parse(read('../schema/realtime-session.schema.json'));
const DEFS = SCHEMA.$defs;
const DTS = read('../src/index.d.ts');
const README = read('../README.md');

// Each object the schema defines, and the interface that declares it here.
const DECLARED = {
  session: 'RealtimeSessionConfig',
  audio: 'RealtimeAudioConfig',
  input: 'RealtimeAudioInputConfig',
  format: 'AudioFormatConfig',
  transcription: 'TranscriptionConfig',
  server_vad: 'ServerVADConfig',
  semantic_vad: 'SemanticVADConfig',
  decisions: 'DecisionsConfig',
  question: 'DecisionQuestion',
  option: 'DecisionOption',
  message: 'ContextMessage',
};

function resolved(node) {
  let found = node;
  while (found.$ref) found = DEFS[found.$ref.split('/').pop()];
  return found;
}

function publicFields(definition) {
  return Object.fromEntries(
    Object.entries(DEFS[definition].properties)
      .filter(([, node]) => !node['x-internal'])
      .map(([name, node]) => [name, resolved(node)]),
  );
}

/** An interface's fields: name -> { optional, type }. */
function declared(name) {
  const match = DTS.match(new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`));
  assert.ok(match, `interface ${name} is declared`);
  const fields = {};
  for (const line of match[1].split('\n')) {
    const field = line.match(/^ {2}(\w+)(\?)?: (.+);$/);
    if (field) fields[field[1]] = { optional: Boolean(field[2]), type: field[3] };
  }
  return fields;
}

/** The doc comment just above an interface, as one line of words. */
function documented(name) {
  const match = DTS.match(new RegExp(`/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\nexport interface ${name} \\{`));
  return match ? match[1].replace(/\n \* ?/g, ' ').replace(/\s+/g, ' ') : '';
}

/** The values a type allows, through a named alias and a `| null`. */
function literals(type) {
  const alias = /^\w+$/.test(type) ? DTS.match(new RegExp(`export type ${type} = ([^;]+);`)) : null;
  const text = alias ? alias[1] : type;
  return new Set([...text.matchAll(/'([^']+)'|\b(\d+)\b/g)].map((m) => (m[1] !== undefined ? m[1] : Number(m[2]))));
}

function readmeRow(field) {
  const rows = README.split('\n').filter((line) => new RegExp(`^\\| \`[a-z_.]*\\b${field}\``).test(line));
  assert.equal(rows.length, 1, `one README limits row for ${field}`);
  return rows[0];
}

const flat = (text) => text.replace(/\s+/g, ' ');

test('every public field is declared, and no internal one is', () => {
  for (const [definition, name] of Object.entries(DECLARED)) {
    const fields = declared(name);
    assert.deepEqual(new Set(Object.keys(fields)), new Set(Object.keys(publicFields(definition))), name);
    const required = Object.keys(fields).filter((field) => !fields[field].optional);
    assert.deepEqual(new Set(required), new Set(DEFS[definition].required ?? []), `${name} required`);
  }
});

test('the values a field takes are the API\'s', () => {
  // An enum or a constant is a literal union here, or listed in the docs
  // where the type is a plain string.
  for (const [definition, name] of Object.entries(DECLARED)) {
    const fields = declared(name);
    for (const [field, node] of Object.entries(publicFields(definition))) {
      const allowed = node.enum ?? ('const' in node ? [node.const] : null);
      if (!allowed) continue;
      const values = literals(fields[field].type);
      if (fields[field].type === 'string') {
        for (const value of allowed) assert.match(documented(name), new RegExp(`\`'?${value}'?\``), `${name}.${field} ${value}`);
      } else {
        assert.deepEqual(values, new Set(allowed), `${name}.${field}`);
      }
    }
  }
});

test('ranges and defaults are the ones documented', () => {
  // In the interface that owns the field, and in the README's table of limits.
  for (const [definition, name] of Object.entries(DECLARED)) {
    for (const [field, node] of Object.entries(publicFields(definition))) {
      if (!('minimum' in node)) continue;
      const said = [`${node.minimum} to ${node.maximum}`];
      if ('default' in node) said.push(`${node.default} by default`);
      if ('multipleOf' in node) said.push(`in steps of ${node.multipleOf}`);
      for (const phrase of said) {
        assert.ok(documented(name).includes(phrase), `${name} says "${phrase}" of ${field}`);
        assert.ok(readmeRow(field).includes(phrase), `README says "${phrase}" of ${field}`);
      }
    }
  }
  const reset = DEFS.decisions.properties.reset_each_turn.default;
  assert.ok(readmeRow('reset_each_turn').includes(`${reset} by default`));
  assert.ok(documented('DecisionsConfig').includes(`${reset} by default`));
});

test('the counts are the ones documented', () => {
  const { questions, messages } = DEFS.decisions.properties;
  const { options } = DEFS.question.properties;
  const decisions = documented('DecisionsConfig');
  assert.ok(decisions.includes(`${questions.minItems} to ${questions.maxItems} of them`));
  assert.ok(decisions.includes(`${questions['x-max-characters']} characters`));
  assert.ok(decisions.includes(`up to ${messages.maxItems} of them and ${messages['x-max-characters']}`));
  assert.ok(documented('DecisionQuestion').includes(`Between ${options.minItems} and ${options.maxItems}`));
  assert.ok(README.includes(`| Questions on a session | up to ${questions.maxItems} |`));
  assert.ok(README.includes(`| ${questions['x-max-characters']} characters in all`));
  assert.ok(README.includes(`| Options on a question | ${options.minItems} to ${options.maxItems} |`));
  assert.ok(README.includes(`up to ${messages.maxItems}, and ${messages['x-max-characters']} characters`));
});

test('nothing internal is offered', () => {
  // A field or value only a superadmin may send is not in the types or the docs.
  const definitions = Object.values(DEFS).filter((definition) => definition.properties);
  const internalFields = definitions.flatMap((definition) =>
    Object.entries(definition.properties).filter(([, node]) => node['x-internal']).map(([field]) => field));
  const internalValues = definitions.flatMap((definition) =>
    Object.entries(definition.properties).flatMap(([field, node]) =>
      (node['x-internal-values'] ?? []).map((value) => [field, value])));
  assert.ok(internalFields.length > 0, 'the schema marks some fields internal');
  const sources = { 'README.md': README, 'index.d.ts': DTS };
  for (const file of readdirSync(new URL('../src/', import.meta.url))) {
    if (file.endsWith('.js')) sources[file] = read(`../src/${file}`);
  }
  for (const [file, text] of Object.entries(sources)) {
    for (const field of internalFields) assert.ok(!text.includes(field), `${field} is in ${file}`);
  }
  for (const [field, value] of internalValues) {
    assert.ok(!flat(README).includes(`or ${value} `), `${field} ${value} in the README`);
    assert.ok(!readmeRow(field).includes(String(value)), `${field} ${value} in the README's limits`);
    assert.ok(!documented('DecisionsConfig').includes(`or ${value} `), `${field} ${value} in DecisionsConfig`);
  }
});

test('every server event is declared with its fields', () => {
  const union = DTS.match(/export type RealtimeServerEvent =([^;]+);/)[1];
  const members = [...union.matchAll(/\| (\w+)/g)].map((m) => m[1]);
  const byType = {};
  for (const member of members) {
    for (const tag of literals(declared(member).type.type)) byType[tag] = member;
  }
  assert.deepEqual(new Set(Object.keys(byType)), new Set(Object.keys(SCHEMA['x-server-events'])));
  for (const [event, fields] of Object.entries(SCHEMA['x-server-events'])) {
    assert.deepEqual(new Set(Object.keys(declared(byType[event]))), new Set(fields), event);
  }
});

test('every client event the SDK sends is one the API takes', () => {
  const source = read('../src/realtime.js');
  const sent = new Set([...source.matchAll(/\{ type: '([a-z_.]+)'/g)].map((m) => m[1]));
  assert.deepEqual(sent, new Set(Object.keys(SCHEMA['x-client-events'])));
  const allowed = new Set(Object.values(SCHEMA['x-client-events']).flat());
  for (const [, key] of source.matchAll(/payload\.([a-z_]+) =/g)) assert.ok(allowed.has(key), key);
});

test('the sample rates are the API\'s', () => {
  const { rate } = DEFS.format.properties;
  assert.deepEqual(new Set(PCM_SAMPLE_RATES), new Set(rate.enum));
  assert.equal(PCM_SAMPLE_RATE, rate.default);
});
