// Reads the zone notes Jack drew on the test site (feedback docs with
// kind: 'zone-note') straight from Firestore and writes them out for review.
// Test-version tooling, not part of the app. Node 18+, no extra packages.
//
//   node tools/read-zone-notes.mjs                 open notes → zone-notes-out/
//   node tools/read-zone-notes.mjs --all           include resolved notes
//   node tools/read-zone-notes.mjs --search <id>   only one search
//   node tools/read-zone-notes.mjs --resolve <id>  mark a note resolved
//
// Output: zone-notes-out/zone-notes.geojson (one Feature per note, context in
// its properties) and zone-notes-out/zone-notes.md (readable summary).
//
// Auth: an OAuth access token for a Google account that can read the
// project's Firestore. Taken from FIRESTORE_TOKEN, else from
// `gcloud auth print-access-token`. The token is never printed.
// Optional: FIRESTORE_QUOTA_PROJECT sets the x-goog-user-project header, for
// accounts whose token is refused without a quota project.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseZoneNote, numberZoneNotes, tagLabel } from '../src/search/zoneNotes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const repoRoot = path.join(appDir, '..');
const outDir = path.join(appDir, 'zone-notes-out');

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { all: false, search: null, resolve: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') args.all = true;
    else if (arg === '--search' || arg === '--resolve') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) fail(`${arg} needs a value.`);
      args[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node tools/read-zone-notes.mjs [--all] [--search <searchId>] [--resolve <noteId>]');
      process.exit(0);
    } else fail(`Unknown argument: ${arg}`);
  }
  return args;
}

// The project the app itself talks to: src/firebase/config.js takes it from
// VITE_FIREBASE_PROJECT_ID (command-center/.env); .firebaserc names the same
// project for deploys and is the fallback when there is no .env.
function readProjectId() {
  let fromEnvFile = null;
  try {
    const env = fs.readFileSync(path.join(appDir, '.env'), 'utf8');
    fromEnvFile = env.match(/^VITE_FIREBASE_PROJECT_ID=(.+)$/m)?.[1]?.trim() || null;
  } catch { /* no .env on this machine */ }
  let fromFirebaserc = null;
  try {
    fromFirebaserc = JSON.parse(fs.readFileSync(path.join(repoRoot, '.firebaserc'), 'utf8')).projects?.default || null;
  } catch { /* no .firebaserc */ }
  if (fromEnvFile && fromFirebaserc && fromEnvFile !== fromFirebaserc) {
    console.warn(`Note: command-center/.env says project "${fromEnvFile}" but .firebaserc says "${fromFirebaserc}"; using the .env one (what the app writes to).`);
  }
  const projectId = fromEnvFile || fromFirebaserc;
  if (!projectId) fail('Could not find the Firebase project id in command-center/.env (VITE_FIREBASE_PROJECT_ID) or .firebaserc.');
  return projectId;
}

function readToken() {
  const fromEnv = process.env.FIRESTORE_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    const token = execSync('gcloud auth print-access-token', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (token) return token;
  } catch { /* gcloud missing or not logged in */ }
  return fail(
    'No Firestore access token.\n'
    + 'Set FIRESTORE_TOKEN to an OAuth access token for a Google account that can read this\n'
    + 'project\'s Firestore (for example the output of `gcloud auth print-access-token`), then run again.'
  );
}

function decodeValue(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return value.timestampValue;
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decodeValue);
  return null;
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

async function firestore(projectId, token, method, pathAndQuery, body) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (process.env.FIRESTORE_QUOTA_PROJECT) headers['x-goog-user-project'] = process.env.FIRESTORE_QUOTA_PROJECT;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents${pathAndQuery}`;
  const response = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!response.ok) {
    const detail = (Array.isArray(json) ? json[0]?.error?.message : json?.error?.message) ?? text.slice(0, 300);
    const hint = response.status === 401 ? ' (the token is missing, wrong or expired)'
      : response.status === 403 ? ' (this account may not have access to the project; FIRESTORE_QUOTA_PROJECT may also be needed)'
      : '';
    fail(`Firestore ${method} failed: HTTP ${response.status}${hint}\n${detail}`);
  }
  return json;
}

async function fetchNotes(projectId, token) {
  // Only `kind` is filtered on the server; status and search are filtered
  // here so no composite index is needed.
  const rows = await firestore(projectId, token, 'POST', ':runQuery', {
    structuredQuery: {
      from: [{ collectionId: 'feedback' }],
      where: { fieldFilter: { field: { fieldPath: 'kind' }, op: 'EQUAL', value: { stringValue: 'zone-note' } } },
    },
  });
  return (rows ?? [])
    .filter(row => row.document)
    .map(row => parseZoneNote({
      id: row.document.name.split('/').pop(),
      ...decodeFields(row.document.fields),
    }));
}

// Numbered per search, oldest first, counting resolved notes too — the same
// numbers the map shows.
function numberPerSearch(notes) {
  const bySearch = new Map();
  for (const note of notes) {
    const key = note.searchId ?? '';
    if (!bySearch.has(key)) bySearch.set(key, []);
    bySearch.get(key).push(note);
  }
  return [...bySearch.values()].flatMap(group => numberZoneNotes(group));
}

function toFeature(note) {
  const { geometry, context, ...rest } = note;
  return {
    type: 'Feature',
    id: note.id,
    geometry,
    properties: {
      ...rest,
      tagLabel: tagLabel(note.tag),
      touchedZoneNumbers: (context?.touchedZones ?? []).map(z => z.number),
      buildSha: context?.buildSha ?? null,
      generatorInfo: context?.generatorInfo ?? null,
      zoneMethod: context?.zoneMethod ?? null,
      zoneCountRequested: context?.zoneCountRequested ?? null,
      context,
    },
  };
}

function toMarkdown(notes, { projectId, all, search }) {
  const lines = [
    '# Zone notes',
    '',
    `Project \`${projectId}\` · ${all ? 'open and resolved' : 'open only'}${search ? ` · search \`${search}\`` : ''} · ${notes.length} note${notes.length === 1 ? '' : 's'} · read ${new Date().toISOString()}`,
    '',
  ];
  if (!notes.length) lines.push('No notes.', '');
  let currentSearch;
  for (const note of notes) {
    if (note.searchId !== currentSearch) {
      currentSearch = note.searchId;
      lines.push(`## ${note.searchName ?? '(unnamed search)'} — \`${note.searchId ?? 'no search id'}\``, '');
    }
    const context = note.context ?? {};
    const touched = (context.touchedZones ?? []).map(z => z.number);
    lines.push(
      `### Note ${note.number} — ${tagLabel(note.tag)}${note.status === 'resolved' ? ' (resolved)' : ''}`,
      '',
      ...String(note.comment || '(no comment)').split('\n').map(line => `> ${line}`),
      '',
      `- Date: ${note.createdAt ?? 'unknown'}`,
      `- Search: ${note.searchName ?? '(unnamed)'}`,
      `- Drawing: ${note.geometry?.type ?? 'missing'}`,
      `- Touched zones: ${touched.length ? touched.join(', ') : 'none'}`,
      `- Requested zones: ${context.zoneCountRequested ?? 'unknown'} · method: ${context.zoneMethod ?? 'unknown'}`,
      `- Build: ${context.buildSha ?? 'unknown'}`,
      `- Generator: ${context.generatorInfo ?? 'not recorded'}`,
      ...(context.trimmed?.length ? [`- Context trimmed to fit: ${context.trimmed.join(', ')}`] : []),
      `- Reporter: ${note.reporter ?? 'unknown'}`,
      `- Note id: \`${note.id}\``,
      '',
    );
  }
  return lines.join('\n');
}

const args = parseArgs(process.argv.slice(2));
const projectId = readProjectId();
const token = readToken();

if (args.resolve) {
  if (!/^[A-Za-z0-9_-]+$/.test(args.resolve)) fail('That does not look like a note id.');
  // Only the status field; exists=true so a mistyped id cannot create a doc.
  // Read first so a feedback report that is not a zone note is left alone.
  const existing = await firestore(projectId, token, 'GET', `/feedback/${args.resolve}`);
  if (decodeFields(existing.fields).kind !== 'zone-note') fail(`feedback/${args.resolve} is not a zone note; left unchanged.`);
  await firestore(projectId, token, 'PATCH',
    `/feedback/${args.resolve}?updateMask.fieldPaths=status&currentDocument.exists=true`,
    { fields: { status: { stringValue: 'resolved' } } });
  console.log(`Note ${args.resolve} marked resolved.`);
} else {
  const notes = numberPerSearch(await fetchNotes(projectId, token))
    .filter(note => args.all || note.status !== 'resolved')
    .filter(note => !args.search || note.searchId === args.search)
    .sort((a, b) => String(a.searchName ?? '').localeCompare(String(b.searchName ?? ''))
      || String(a.searchId ?? '').localeCompare(String(b.searchId ?? ''))
      || a.number - b.number);

  fs.mkdirSync(outDir, { recursive: true });
  const geojsonPath = path.join(outDir, 'zone-notes.geojson');
  const markdownPath = path.join(outDir, 'zone-notes.md');
  const withGeometry = notes.filter(note => note.geometry);
  fs.writeFileSync(geojsonPath, JSON.stringify({ type: 'FeatureCollection', features: withGeometry.map(toFeature) }, null, 2));
  fs.writeFileSync(markdownPath, toMarkdown(notes, { projectId, all: args.all, search: args.search }));
  console.log(`${notes.length} note${notes.length === 1 ? '' : 's'} (${args.all ? 'open and resolved' : 'open'}) from project ${projectId}`);
  if (withGeometry.length !== notes.length) console.log(`${notes.length - withGeometry.length} had unreadable geometry and are only in the markdown.`);
  console.log(geojsonPath);
  console.log(markdownPath);
}
