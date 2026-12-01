import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { escapeHtml } from './share-previews.mjs';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
export const legalPage = 'legal/index.html';
export const legalOptions = {
  legal: { type: 'string' },
  production: { type: 'boolean' },
};

function repositoryRoots() {
  const { status, stdout } = spawnSync(
    'git',
    ['-C', root, 'worktree', 'list', '--porcelain', '-z'],
    {
      encoding: 'utf8',
    },
  );
  const worktrees = status === 0 ? stdout.split('\0') : [];
  return [
    root,
    ...worktrees.filter((part) => part.startsWith('worktree ')).map((part) => part.slice(9)),
  ];
}

export function legalDetails(origin, { legal, production }) {
  const hostname = new URL(origin).hostname.replace(/\.$/, '');
  const example = /(?:^|\.)example\.(?:com|net|org)$|\.example$/.test(hostname);
  if (legal === undefined) {
    if (production || !example) throw new Error('Production builds require --legal.');
    return null;
  }

  let bytes;
  try {
    const roots = repositoryRoots();
    const inRepository = (path) =>
      roots.some((dir) => {
        const fromRoot = relative(dir, path);
        return fromRoot !== '..' && !fromRoot.startsWith('..' + sep) && !isAbsolute(fromRoot);
      });
    if (!legal || inRepository(resolve(legal))) throw new Error();
    const file = realpathSync(legal);
    if (inRepository(file) || !statSync(file).isFile()) throw new Error();
    bytes = readFileSync(file, 'utf8');
  } catch {
    throw new Error('--legal requires a readable JSON file outside the repository.');
  }
  let data;
  try {
    data = JSON.parse(bytes);
  } catch {
    // JSON.parse errors can include the private input.
    throw new Error('--legal file must contain valid JSON.');
  }
  const fields = {
    operator: data?.operator,
    place: data?.place,
    contact: data?.contact,
    'purpose.de': data?.purpose?.de,
    'purpose.en': data?.purpose?.en,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || !value.trim() || /\bFILL\s+IN\b/i.test(value)) {
      throw new Error(
        `--legal field ${key} must be a nonempty string without FILL IN placeholders.`,
      );
    }
    fields[key] = value.trim();
  }
  return fields;
}

export function renderLegal(details = null, date = new Date()) {
  const template = readFileSync(new URL('../legal/index.html', import.meta.url), 'utf8');
  const timeZone = 'Europe/Vienna';
  const dateOptions = { dateStyle: 'long', timeZone };
  const values = {
    operator: '',
    place: '',
    contact: '',
    'purpose.de': '',
    'purpose.en': '',
    ...details,
    isoDate: new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone }).format(date),
    dateDe: new Intl.DateTimeFormat('de-AT', dateOptions).format(date),
    dateEn: new Intl.DateTimeFormat('en-GB', dateOptions).format(date),
    previewOnly: details ? 'hidden' : '',
    configuredOnly: details ? '' : 'hidden',
  };
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, field) => escapeHtml(values[field]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [origin, ...args] = process.argv.slice(2);
  try {
    const { values } = parseArgs({ args, options: legalOptions });
    legalDetails(origin, values);
  } catch (error) {
    console.error(`Public site: ${error.message}`);
    process.exitCode = 1;
  }
}
