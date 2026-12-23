#!/usr/bin/env node
// Builds on one's own computer (15 §8.6), a command each:
//
//   node scripts/build.mjs app      the desktop app for this computer
//   node scripts/build.mjs server   the server and its page in a folder
//   node scripts/build.mjs docker   the server's image for `docker compose up`
//   node scripts/build.mjs clean    what the builds leave behind
//
// What is made lies in builds/. The bundles for every system are CI's
// (.github/workflows): here is what this computer itself runs. What is missing
// is said before anything is built. No dependencies besides Node.

import { spawnSync } from 'node:child_process';
import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'builds');
const DIST = join(ROOT, 'packages/ui/dist');
const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';
const GB = 1024 ** 3;
const MB = 1024 ** 2;

const HELP = `Сборки на этом компьютере. Готовое лежит в папке builds.

  node scripts/build.mjs app      приложение для этого компьютера
  node scripts/build.mjs server   сервер: программа и страница в папке
  node scripts/build.mjs docker   образ сервера для docker compose up
  node scripts/build.mjs clean    убрать кэш сборок, несколько гигабайт
`;

/** The WASM cores of the page: their folder in packages/ and their crate. */
const CORES = [
  ['backend', 'strata_core', 'strata-core-wasm'],
  ['layout', 'strata_layout', 'strata-layout-wasm'],
  ['search', 'strata_search', 'strata-search-wasm'],
];
/** Crates the page has nothing of. */
const NOT_OF_PAGE = new Set(['strata-cli', 'strata-client', 'strata-desktop', 'strata-server']);

/** What `tauri build` makes for a system, and its folder in the bundles'. */
const BUNDLES = { darwin: ['app', 'macos'], win32: ['nsis', 'nsis'] };

const CLANG_WIN =
  'clang: winget install LLVM.LLVM, затем добавить C:\\Program Files\\LLVM\\bin в PATH';

/** What the app is built with on Linux: the same as in ci.yml. */
const LINUX = [
  'libwebkit2gtk-4.1-dev',
  'librsvg2-dev',
  'libayatana-appindicator3-dev',
  'libxdo-dev',
  'libssl-dev',
  'patchelf',
];

/** Commands that may be scripts on Windows: only a shell starts them there. */
const SCRIPTS = new Set(['pnpm', 'corepack', 'wasm-pack']);

const say = (text) => console.log(text);
const from = (path) => relative(process.cwd(), path) || '.';

function stop(text) {
  console.error(`\n${text}`);
  process.exit(1);
}

/** The repository's own folder, whichever of its worktrees this is. */
function home() {
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const git = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  const common = git.status === 0 ? git.stdout.trim() : '';
  return common.endsWith('.git') ? dirname(common) : ROOT;
}

// One `target` for every worktree: what the crates depend on is built once,
// and gigabytes are not kept twice.
const TARGET = process.env.CARGO_TARGET_DIR ?? join(home(), 'target');
const env = { ...process.env, CARGO_TARGET_DIR: TARGET, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' };

function start(cmd, args, options) {
  if (!WIN || !SCRIPTS.has(cmd)) return spawnSync(cmd, args, { env, ...options });
  return spawnSync([cmd, ...args].join(' '), { env, ...options, shell: true });
}

/** What a command says; null — it is not there, or it fails. */
function heard(cmd, args) {
  const r = start(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function run(title, cmd, args, cwd = ROOT) {
  say(`\n→ ${title}`);
  const r = start(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) stop('Не получилось. Причина — в строках выше.');
}

/** pnpm by itself, or by corepack: it comes with Node and takes the version of package.json. */
let pnpmBy = ['pnpm'];
const pnpm = (title, args) => run(title, pnpmBy[0], [...pnpmBy.slice(1), ...args]);

/** The latest change of a file in the folder, ms. */
function changed(path) {
  const s = statSync(path);
  if (!s.isDirectory()) return s.mtimeMs;
  return Math.max(0, ...readdirSync(path).map((name) => changed(join(path, name))));
}

/** The cores that are not built, or are older than what they are built of. */
function staleCores() {
  const crates = readdirSync(join(ROOT, 'crates')).filter((name) => !NOT_OF_PAGE.has(name));
  const of = ['Cargo.lock', '.cargo', ...crates.map((name) => join('crates', name))];
  const latest = Math.max(...of.map((path) => changed(join(ROOT, path))));
  return CORES.filter(([folder, name]) => {
    const wasm = join(ROOT, 'packages', folder, 'pkg', `${name}_bg.wasm`);
    return !existsSync(wasm) || statSync(wasm).mtimeMs < latest;
  });
}

/** `llvm-ar` of the toolchain: Apple's does not pack WASM objects (CLAUDE.md). */
function llvmAr() {
  const sysroot = heard('rustc', ['--print', 'sysroot']);
  const host = heard('rustc', ['-vV'])?.match(/^host: (.+)$/m)?.[1];
  const ar = sysroot && host ? join(sysroot, 'lib/rustlib', host, 'bin/llvm-ar') : '';
  return existsSync(ar) ? ar : null;
}

/** Everything the build needs is here, or all that is not is said at once. */
function ready(cores, gigabytes, need = []) {
  if (Number(process.versions.node.split('.')[0]) < 22) need.push('Node 22 или новее: nodejs.org');
  if (!heard('pnpm', ['--version'])) {
    if (heard('corepack', ['pnpm', '--version'])) pnpmBy = ['corepack', 'pnpm'];
    else need.push('pnpm: npm install -g pnpm@10');
  }
  if (!heard('cargo', ['--version'])) {
    need.push('Rust: rustup.rs');
  } else if (cores.length > 0) {
    if (!heard('wasm-pack', ['--version'])) {
      need.push('wasm-pack: cargo install wasm-pack --locked');
    }
    // A part of the core is assembler for WASM, and only clang takes it. On a
    // Mac it is there with Xcode's tools; what is missing there is the archiver.
    if (process.platform !== 'darwin') {
      if (!heard('clang', ['--version']))
        need.push(WIN ? CLANG_WIN : 'clang: sudo apt install clang');
    } else if (!env.AR_wasm32_unknown_unknown) {
      const ar = llvmAr();
      if (ar) env.AR_wasm32_unknown_unknown = ar;
      else need.push('llvm-tools: rustup component add llvm-tools');
    }
  }
  if (need.length > 0) stop(`Не хватает:\n${need.map((line) => `  ${line}`).join('\n')}`);

  const disk = statfsSync(ROOT);
  const free = (disk.bavail * disk.bsize) / GB;
  if (free < gigabytes) {
    stop(
      `Мало места: свободно ${free.toFixed(1)} ГБ, нужно ${gigabytes} ГБ. ` +
        'Кэш прошлых сборок убирает node scripts/build.mjs clean.',
    );
  }
}

/** The page the app and the server show: packages/ui/dist. */
function page(cores) {
  pnpm('Библиотеки страницы', ['install', '--frozen-lockfile']);
  for (const [folder, name, crate] of cores) {
    const to = ['--out-dir', join('../../packages', folder, 'pkg'), '--out-name', name];
    const args = ['build', join('crates', crate), '--target', 'web', ...to];
    run(`Ядро для страницы: ${name}`, 'wasm-pack', [...args, '--release', '--no-pack']);
  }
  pnpm('Страница', ['--filter', '@strata/ui', 'build']);
}

const copy = (what, to) =>
  cpSync(what, to, { recursive: true, force: true, mode: constants.COPYFILE_FICLONE });

/** The page's files with packed copies beside them: what the image has too (Dockerfile). */
function packed(to) {
  rmSync(to, { recursive: true, force: true });
  copy(DIST, to);
  for (const name of readdirSync(to, { recursive: true })) {
    const file = join(to, name);
    if (!/\.(js|mjs|css|wasm|json|svg|html)$/.test(name) || statSync(file).size <= 1024) continue;
    writeFileSync(`${file}.gz`, gzipSync(readFileSync(file), { level: 9 }));
  }
}

function size(path) {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (!s?.isDirectory()) return s?.size ?? 0;
  return readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0);
}

const weight = (path) => `${Math.round(size(path) / MB)} МБ`;

function app() {
  const [kind, folder] = BUNDLES[process.platform] ?? ['appimage', 'appimage'];
  const cores = staleCores();
  const need = [];
  if (process.platform === 'linux' && !heard('pkg-config', ['--modversion', 'webkit2gtk-4.1'])) {
    need.push(`WebKitGTK: sudo apt install ${LINUX.join(' ')}`);
  }
  ready(cores, existsSync(join(TARGET, 'release/deps')) ? 2 : 4, need);
  page(cores);
  const bundle = join(TARGET, 'release/bundle', folder);
  rmSync(bundle, { recursive: true, force: true });
  // The page is built already, and pnpm, which the config would call for it,
  // may be nowhere on PATH.
  const config = JSON.stringify({ build: { beforeBuildCommand: null } });
  const tauri = join(ROOT, 'node_modules/@tauri-apps/cli/tauri.js');
  run(
    'Приложение, первый раз это несколько минут',
    process.execPath,
    [tauri, 'build', '--bundles', kind, '--config', config],
    join(ROOT, 'crates/strata-desktop'),
  );
  mkdirSync(OUT, { recursive: true });
  for (const name of readdirSync(bundle)) {
    if (!/\.(app|exe|AppImage)$/.test(name)) continue;
    const to = join(OUT, name);
    rmSync(to, { recursive: true, force: true });
    copy(join(bundle, name), to);
    say(`\nГотово: ${from(to)}, ${weight(to)}`);
    if (kind === 'app') say(`Открыть: open "${to}"`);
  }
}

function server() {
  const cores = staleCores();
  ready(cores, existsSync(join(TARGET, 'release/deps')) ? 1 : 3);
  page(cores);
  const args = ['build', '--release', '--locked', '-p', 'strata-cli'];
  run('Программа сервера, первый раз это несколько минут', 'cargo', args);
  const to = join(OUT, 'server');
  const program = join(to, `strata${EXE}`);
  mkdirSync(to, { recursive: true });
  rmSync(program, { force: true });
  copy(join(TARGET, `release/strata${EXE}`), program);
  packed(join(to, 'web'));
  say(`\nГотово: ${from(to)}, ${weight(to)}`);
  // The data is somewhere of its own: the next build replaces this folder.
  const data = join(homedir(), 'gexogon-server');
  say(`Запустить: "${program}" serve --data "${data}" --web "${join(to, 'web')}"`);
  say('Открыть: http://localhost:8080');
}

/** All that follows `docker` goes to `docker build`: `--platform linux/amd64`, say. */
function docker(...more) {
  if (!heard('docker', ['info'])) stop('Docker не отвечает. Запустите Docker Desktop и повторите.');
  const cores = staleCores();
  ready(cores, 4);
  page(cores);
  // The page is the same for every system and is given ready: the image then
  // builds the program alone, in half the room.
  const web = join(OUT, '.page');
  mkdirSync(OUT, { recursive: true });
  packed(web);
  const args = ['build', '--build-context', `page=${web}`, '--tag', 'gexogon-server'];
  run('Образ, первый раз это несколько минут', 'docker', [...args, ...more, ROOT]);
  rmSync(web, { recursive: true, force: true });
  say('\nГотово: образ gexogon-server');
  say('Запустить: docker compose up -d');
  say('Открыть: http://localhost:8080');
}

function clean() {
  const caches = [
    join(home(), 'target'),
    join(ROOT, 'target'),
    DIST,
    join(ROOT, 'packages/ui/test-results'),
    join(ROOT, 'packages/ui/playwright-report'),
  ];
  let freed = 0;
  for (const path of new Set(caches)) {
    if (!existsSync(path)) continue;
    const bytes = size(path);
    rmSync(path, { recursive: true, force: true });
    freed += bytes;
    say(`Убрано ${(bytes / GB).toFixed(1)} ГБ: ${path}`);
  }
  if (freed === 0) say('Убирать нечего.');
  else if (existsSync(OUT)) say('Готовое в builds на месте.');
}

const [name, ...more] = process.argv.slice(2);
const command = { app, server, docker, clean }[name];
if (!command) {
  say(HELP);
  process.exit(name ? 1 : 0);
}
command(...more);
