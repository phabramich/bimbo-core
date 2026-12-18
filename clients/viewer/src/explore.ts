import { getAgentGuide } from './agentGuide';
import { getSummary, inspectEntity, type EntityRecord, type QueryResult } from './api';
import { record, type Values } from './plugins/definition';
import type { BimboSdk } from './sdk';

const reports = ['checks', 'clashes', 'quantities', 'coordination', 'norms'];
const filters = new Set([
  'types', 'parentId', 'buildingId', 'sectionId', 'storeyId', 'zoneId', 'systemId', 'typeId',
  'domain', 'mark', 'nameContains', 'bbox', 'structuralOnly', 'asOfPhaseId',
]);
const encoder = new TextEncoder();
const child = (path: string, key: string) =>
  (path === '/' ? '' : path) + '/' + encodeURIComponent(key).replaceAll('%3A', ':');
const fieldName = /^\w+(?:\.\w+)*$/;
const pageOptions = new Set(['path', 'docId', 'baseRevision', 'filter', 'fields', 'offset', 'limit', 'grep', 'where', 'count']);
export const comparisons = ['=', '!=', '<', '<=', '>', '>=', 'contains', 'exists'];

interface Changes {
  createdIds?: string[];
  updatedIds?: string[];
  deletedIds?: string[];
  diagnostics?: unknown[];
}

export function compactChanges(changes: Changes) {
  const { createdIds = [], updatedIds = [], deletedIds = [] } = changes;
  return {
    createdIds: createdIds.slice(0, 20), updatedIds: updatedIds.slice(0, 20), deletedIds: deletedIds.slice(0, 20),
    counts: { created: createdIds.length, updated: updatedIds.length, deleted: deletedIds.length },
    diagnosticCount: changes.diagnostics?.length ?? 0,
  };
}

function part(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key))
    throw Error('Unknown field: ' + key);
  return (value as Values)[key];
}

// A listing contains scalar values or small directory entries, never a nested subtree.
function brief(value: unknown): unknown {
  if (Array.isArray(value))
    return value.length <= 4 && value.every(n => typeof n === 'number') ? value : { items: value.length };
  if (record(value)) return { keys: Object.keys(value).length };
  if (typeof value === 'string' && value.length > 256) return { chars: value.length };
  return value;
}

function lookup(row: Values, field: string) {
  return field.split('.').reduce<unknown>((v, k) =>
    v && typeof v === 'object' && Object.hasOwn(v, k) ? (v as Values)[k] : undefined, row);
}

// Show real parameter paths in a one-row sample without expanding geometry.
function sampleFields(row: Values) {
  const entries: [string, unknown][] = [];
  function visit(obj: Values, prefix = '') {
    for (const [key, value] of Object.entries(obj)) {
      if (!prefix && ['id', 'type', 'parent', 'name'].includes(key)) continue;
      if (entries.length >= 20) return;
      if (!prefix && record(value)) visit(value, key + '.');
      else entries.push([prefix + key, brief(value)]);
    }
  }
  visit(row);
  return Object.fromEntries(entries);
}

function validField(key: unknown): key is string {
  return typeof key === 'string' && key.length <= 100 && fieldName.test(key);
}

function predicate(condition: unknown) {
  if (!record(condition)) throw Error('Expected {field, op, value}');
  const { field, op, value } = condition;
  if (!validField(field) || typeof op !== 'string' || !comparisons.includes(op))
    throw Error('Expected a dotted field and one of ' + comparisons.join(', '));
  if (op === 'exists') {
    if (value !== undefined && typeof value !== 'boolean') throw Error('exists expects a boolean');
    return (row: EntityRecord) => (lookup(row, field) !== undefined) === (value ?? true);
  }
  if (op === 'contains' && typeof value !== 'string') throw Error('contains expects a string');
  if (op === '=' || op === '!=' || op === 'contains') {
    if (!['string', 'number', 'boolean'].includes(typeof value) && value !== null)
      throw Error('Expected a scalar value');
    return (row: EntityRecord) => {
      const actual = lookup(row, field);
      if (op === 'contains')
        return typeof actual === 'string' && actual.toLowerCase().includes(String(value).toLowerCase());
      return actual !== undefined && (op === '=' ? actual === value : actual !== value);
    };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw Error('Expected a finite number (lengths in m)');
  return (row: EntityRecord) => {
    const n = lookup(row, field);
    if (typeof n !== 'number') return false;
    if (op === '<') return n < value;
    if (op === '>') return n > value;
    return op === '<=' ? n <= value : n >= value;
  };
}

// Return the first matching field, with enough context to open it. No user regex on the UI thread.
function grep(value: unknown, needle: string, path: string): Values | undefined {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const sub = child(path, k);
      if (!Array.isArray(value) && k.toLowerCase().includes(needle)) return { path: sub, value: brief(v) };
      const found = grep(v, needle, sub);
      if (found) return found;
    }
  } else {
    const text = String(value);
    const at = text.toLowerCase().indexOf(needle);
    if (at >= 0) return { path, value: text.length > 256 ? text.slice(Math.max(0, at - 32), at + 160) : value };
  }
}

function integer(value: unknown, min: number, max: number, name: string) {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max)
    throw Error(name + ' must be an integer in ' + min + '–' + max);
  return Number(value);
}

export async function browse(b: BimboSdk, options: Values, guard: () => void, budget = 32) {
  guard();
  for (const key of Object.keys(options)) if (!pageOptions.has(key)) throw Error('Unknown option: ' + key);
  const searchOptions = [options.grep, options.filter, options.fields, options.where, options.count];
  if (encoder.encode(JSON.stringify(searchOptions)).length > 4096) throw Error('Narrow the search options to 4 KiB');
  const docId = b.docId()!;
  const baseRevision = b.revision();
  const offset = integer(options.offset ?? 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  if ((offset || options.docId !== undefined || options.baseRevision !== undefined) &&
      (options.docId !== docId || options.baseRevision !== baseRevision))
    throw Error('For continuation pass next unchanged, including docId and baseRevision.');
  const limit = integer(options.limit ?? 20, 1, 100, 'limit');
  const hasSearch = searchOptions.some(value => value !== undefined);
  const raw = options.path ?? (hasSearch ? '/entities' : '/');
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > 2048)
    throw Error('Expected an absolute BIM path starting with /');
  const parts = raw.split('/').filter(Boolean).map(decodeURIComponent);
  const path = '/' + parts.map(encodeURIComponent).join('/').replaceAll('%3A', ':');
  const [dir, id, ...tail] = parts;
  const requested = options.fields ?? [];
  if (!Array.isArray(requested) || requested.length > 12 || !requested.every(validField))
    throw Error('Expected up to 12 dotted field names');
  const names: string[] = requested;
  const project = (row: Values) => Object.fromEntries(names.map(k => [k, brief(lookup(row, k)) ?? null]));
  let reads = 0;
  async function checked<T>(request: () => Promise<T>) {
    guard();
    if (reads >= budget) throw Error('Read limit reached. Narrow the query or follow next in a new call.');
    reads++;
    const value = await request();
    guard();
    if (record(value) && value.isError) throw Error(String(value.error));
    if (record(value) && 'revision' in value && value.revision !== baseRevision) throw Error('Stale read');
    return value;
  }
  function page(total: number, rows: unknown[]) {
    let bytes = 0;
    const items = [];
    for (const row of rows) {
      bytes += encoder.encode(JSON.stringify(row)).length + 1;
      if (bytes > 12000) {
        if (!items.length) throw Error('Entry too large. Request fewer fields or a shorter path.');
        break;
      }
      items.push(row);
    }
    const end = offset + items.length;
    const next = end < total ? { ...options, path, limit, offset: end, docId, baseRevision } : null;
    return { reads, result: { path, offset, total, items, next } };
  }
  function fields(value: unknown, keys: string[]) {
    const target = keys.reduce<unknown>(part, value);
    if (typeof target === 'string' && target.length > 256) {
      const chunks = target.match(/[\s\S]{1,200}/gu) ?? [];
      return page(chunks.length, chunks.slice(offset, offset + limit));
    }
    if (!target || typeof target !== 'object') return page(1, offset ? [] : [target]);
    const array = Array.isArray(target);
    const keysInTarget = array ? [] : Object.keys(target);
    const total = array ? target.length : keysInTarget.length;
    const rows = [];
    for (let i = offset; i < Math.min(offset + limit, total); i++) {
      const key = array ? String(i) : keysInTarget[i]!;
      const value = part(target, key);
      const item = { key, value, path: child(path, key) };
      rows.push(names.length ? project(item) : { ...item, value: brief(value) });
    }
    return page(total, rows);
  }
  const cache = new Map<string, EntityRecord>();
  const get = async (key: string) => {
    if (!/^[\w:-]{1,128}$/.test(key)) throw Error('Invalid entity ID');
    const hit = cache.get(key);
    if (hit) return hit;
    const entity = (await checked(() => inspectEntity(docId, key, false))).entity;
    cache.set(key, entity);
    return entity;
  };

  const listing = dir === 'tree' || (dir === 'entities' && !id) || (dir === 'types' && !!id);
  if (!listing && ['filter', 'grep', 'where', 'count'].some(key => options[key] !== undefined))
    throw Error('Search on /entities, /types/{type} or /tree/{id}');
  if (!dir) {
    return fields({
      tree: 'Site and children by ownership', types: 'Counts, then entities by type',
      entities: 'Find by filter or open /entities/{id}/field', guide: 'Examples and conventions',
      schema: 'Intent and entity fields', reports: reports.join(', '),
    }, []);
  }
  if (dir === 'guide') return fields(getAgentGuide(), parts.slice(1));
  if (dir === 'schema') {
    if (!id) return fields({ intent: 'Commands', entity: 'Model objects', definitions: 'Shared types' }, []);
    if (!['intent', 'entity', 'definitions'].includes(id)) throw Error('Unknown schema collection');
    const schema = await checked(async () => {
      const res = await fetch('/api/v1/schema');
      if (!res.ok) throw Error('Schema unavailable');
      return res.json();
    });
    const types = (key: string) => Object.fromEntries(
      schema[key].oneOf.map((item: { properties: { type: { enum: string[] } } }) => [item.properties.type.enum[0], item]),
    );
    return fields(id === 'definitions'
      ? { ...schema.intent.definitions, ...schema.entity.definitions }
      : types(id), tail);
  }
  if (dir === 'reports') {
    if (!id) return fields(Object.fromEntries(reports.map(key => [key, 'Report'])), []);
    if (!reports.includes(id)) throw Error('Unknown report');
    return fields(await checked(() => b.agent!.execute('bimbo_report', { report: id })), tail);
  }
  if (dir === 'entities' && id) return fields(await get(id), tail);
  if (dir === 'types' && !id) return fields((await checked(() => getSummary(docId))).countsByType, []);
  if (!listing || (dir === 'types' && tail.length)) throw Error('Unknown path. Start with /');
  const filter = options.filter ?? {};
  if (!record(filter) || Object.keys(filter).some(key => !filters.has(key)))
    throw Error('Invalid filter. See /guide/explore');
  const where = options.where ?? [];
  if (!Array.isArray(where) || where.length > 12) throw Error('Expected up to 12 conditions in where');
  const tests = where.map(predicate);
  if (options.count !== undefined && typeof options.count !== 'boolean') throw Error('count must be a boolean');
  if (options.count && names.length) throw Error('Use either count or fields');
  if (options.grep !== undefined && (typeof options.grep !== 'string' || !options.grep.trim()))
    throw Error('Expected a non-empty literal for grep');
  const needle = (options.grep as string | undefined)?.toLowerCase();
  const search = !!needle || tests.length > 0;
  const sample = limit === 1 && !names.length && !needle && !options.count;
  const query: Values = {
    ...filter, compact: !sample && !search && names.every(k => ['id', 'type', 'name', 'parent'].includes(k)),
  };
  if (dir === 'tree') {
    if (filter.parentId || (!id && filter.types)) throw Error('Use /entities for a custom parent or root filter');
    if (!id) query.types = ['Site'];
    else {
      const chain = parts.slice(1);
      if (chain.length > 16) throw Error('Use /tree/{id} to jump to a subtree');
      for (const [i, key] of chain.entries()) {
        const node = await get(key);
        if (i && node.parent !== chain[i - 1]) throw Error('Invalid ownership path');
      }
      query.parentId = chain.at(-1);
    }
  } else if (dir === 'types') {
    if (filter.types) throw Error('Type already specified by path');
    query.types = [id];
  }
  // The cursor counts candidates, not hits. Stop at the first page of matches.
  // A sparse scan yields a continuation after 16 chunks even if it found nothing.
  let cursor = offset;
  let candidates = 0;
  let bytes = 0;
  let hits = 0;
  const withStorey = names.some(k => k.startsWith('storey.'));
  const items = [];
  scan: for (let chunk = 0; chunk < 16; chunk++) {
    if (chunk && reads >= budget) break;
    const request = { ...query, offset: cursor, limit: search ? 500 : options.count ? 1 : limit };
    const batch = await checked(() => b.query(request) as Promise<QueryResult<EntityRecord>>);
    candidates = batch.total;
    if (options.count && !search) {
      hits = Math.max(0, candidates - cursor);
      cursor += hits;
      break;
    }
    if (!batch.items.length && cursor < candidates) throw Error('Incomplete query page');
    for (const entity of batch.items) {
      const target = '/entities/' + entity.id;
      if (!tests.every(test => test(entity))) { cursor++; continue; }
      const match = needle ? grep(entity, needle, target) : undefined;
      if (needle && !match) { cursor++; continue; }
      if (options.count) { cursor++; hits++; continue; }
      let source = entity;
      if (withStorey) {
        let owner = entity;
        while (owner.type !== 'Storey' && owner.parent) {
          if (reads >= budget && items.length && !cache.has(owner.parent)) break scan;
          owner = await get(owner.parent);
        }
        source = { ...entity, storey: owner.type === 'Storey' ? owner : null };
      }
      const row = names.length
        ? project(source)
        : {
            id: entity.id, type: entity.type, name: brief(entity.name), parent: entity.parent,
            path: dir === 'tree' ? path + '/' + entity.id : target,
            ...(match ? { match } : {}),
            ...(sample ? { sample: sampleFields(entity) } : {}),
          };
      bytes += encoder.encode(JSON.stringify(row)).length + 1;
      if (bytes > 12000) {
        if (!items.length) throw Error('Entry too large. Request fewer fields.');
        break scan;
      }
      items.push(row);
      cursor++;
      if (items.length >= limit) break scan;
    }
    if (cursor >= candidates) break;
  }
  const next = cursor < candidates ? { ...options, path, limit, offset: cursor, docId, baseRevision } : null;
  const total = search ? (offset === 0 && !next ? (options.count ? hits : items.length) : null) : candidates;
  return { reads, result: {
    path, offset, total, items, next,
    ...(options.count ? { count: hits } : {}),
    ...(search ? { candidates, scanned: cursor - offset } : {}),
  } };
}
