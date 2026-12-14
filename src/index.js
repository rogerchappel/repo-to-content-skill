import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CLI_USAGE = 'Usage: repo-to-content <repo-dir> [--format json|markdown] [--include-history]';
const MAX_SCAN_DEPTH = 32;
const MAX_SCAN_FILES = 10000;
const SCAN_EXCLUDED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'vendor'
]);

export async function analyzeRepo(repoDir) {
  const root = path.resolve(repoDir);
  let rootInfo;
  try {
    rootInfo = await stat(root);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw inputError(`repository directory does not exist: ${root}`);
    }
    throw error;
  }
  if (!rootInfo.isDirectory()) throw inputError(`repository path is not a directory: ${root}`);
  const { files, warnings: scanWarnings } = await listFiles(root);
  const packageMetadata = files.includes('package.json')
    ? await readJson(path.join(root, 'package.json'))
    : { value: null, error: null };
  const packageJson = packageMetadata.value;
  const readmeFile = await readFirst(files, root, /^readme\.md$/i);
  const readme = readmeFile?.content ?? '';
  const docs = files.filter((file) => file.startsWith('docs/'));
  const tests = files.filter((file) => /(^|\/)(test|tests|__tests__)\//.test(file) || /\.(test|spec)\./.test(file));
  const scripts = packageJson?.scripts ?? {};

  return {
    repoDir: root,
    name: packageJson?.name ?? path.basename(root),
    description: packageJson?.description ?? firstParagraph(readme) ?? '',
    files,
    evidence: {
      readme: Boolean(readme),
      readmePath: readmeFile?.path ?? null,
      docs,
      tests,
      scripts: Object.keys(scripts)
    },
    claims: buildClaims({ packageJson, readme, docs, tests, scripts }),
    demoCommands: buildDemoCommands({ scripts, readme }),
    warnings: [...buildWarnings({ readme, tests, scripts, packageJsonError: packageMetadata.error }), ...scanWarnings],
    readiness: scoreReadiness({ readme, tests, scripts })
  };
}

export async function recentCommits(repoDir, limit = 5) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new RangeError('limit must be an integer from 1 to 20');
  try {
    const { stdout } = await execFileAsync('git', ['-C', path.resolve(repoDir), 'log', `-${limit}`, '--format=%s'], { timeout: 2000, maxBuffer: 65536 });
    return stdout.split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

export function scoreReadiness({ readme, tests, scripts }) {
  return [Boolean(readme), tests.length > 0, Boolean(scripts.smoke)].filter(Boolean).length;
}

export function buildBrief(analysis) {
  return {
    title: `${analysis.name} launch brief`,
    generatedAt: new Date(0).toISOString(),
    summary: analysis.description || 'No package description found.',
    proofPaths: proofPaths(analysis),
    claims: analysis.claims,
    demoCommands: analysis.demoCommands,
    posts: {
      short: draftShortPost(analysis),
      technical: draftTechnicalPost(analysis)
    },
    warnings: analysis.warnings,
    readiness: analysis.readiness,
    sideEffects: ['local-filesystem-read']
  };
}

export function toMarkdown(brief) {
  const lines = [
    `# ${brief.title}`,
    '',
    `Generated: ${brief.generatedAt}`,
    '',
    brief.summary,
    '',
    `Readiness: ${brief.readiness}/3`,
    '',
    '## Evidence',
    ...brief.proofPaths.map((item) => `- ${item}`),
    '',
    '## Claims',
    ...brief.claims.map((item) => `- ${item}`),
    '',
    '## Demo Commands',
    ...brief.demoCommands.map((item) => `- \`${item}\``),
    '',
    '## Draft Posts',
    '',
    brief.posts.short,
    '',
    brief.posts.technical,
    '',
    '## Warnings',
    ...(brief.warnings.length ? brief.warnings.map((item) => `- ${item}`) : ['- None'])
  ];
  return `${lines.join('\n')}\n`;
}

export async function runCli(argv, io) {
  const args = parseArgs(argv);
  if (args.help || !args.repoDir) {
    io.stdout.write(`${CLI_USAGE}\n`);
    return;
  }
  if (!['json', 'markdown'].includes(args.format)) {
    throw cliError(`unsupported format "${args.format}"; expected json or markdown`);
  }
  const analysis = await analyzeRepo(path.resolve(io.cwd, args.repoDir));
  const brief = buildBrief(analysis);
  if (args.includeHistory) brief.recentCommits = await recentCommits(analysis.repoDir);
  io.stdout.write(args.format === 'json' ? `${JSON.stringify(brief, null, 2)}\n` : toMarkdown(brief));
  if (brief.warnings.length > 0) {
    io.stderr.write(`${brief.warnings.length} warning(s) need review\n`);
  }
}

function buildClaims({ packageJson, readme, docs, tests, scripts }) {
  const claims = [];
  if (packageJson?.description) claims.push(`Describes itself as: ${packageJson.description}`);
  if (readme) claims.push('Includes README-backed usage context.');
  if (docs.length > 0) claims.push(`Includes ${docs.length} documentation file(s).`);
  if (tests.length > 0) claims.push(`Includes ${tests.length} test-related file(s).`);
  if (scripts.smoke) claims.push('Provides a smoke command for local verification.');
  return claims;
}

function buildDemoCommands({ scripts, readme }) {
  const preferred = ['smoke', 'test', 'check', 'build'].filter((script) => scripts[script]);
  if (preferred.length) return preferred.map((script) => `npm run ${script}`);
  return readme ? ['Review README for manual demo steps'] : [];
}

function buildWarnings({ readme, tests, scripts, packageJsonError }) {
  const warnings = [];
  if (packageJsonError) warnings.push(`Invalid package.json; package metadata was ignored: ${packageJsonError}`);
  if (!readme) warnings.push('README evidence missing; avoid usage claims until documented.');
  if (tests.length === 0) warnings.push('No test evidence found; avoid reliability claims.');
  if (!scripts.smoke) warnings.push('No smoke script found; demo command may need manual confirmation.');
  if (scripts.publish) warnings.push('Publish script found; do not run external release actions from this workflow.');
  return warnings;
}

function proofPaths(analysis) {
  const paths = [];
  if (analysis.evidence.readmePath) paths.push(analysis.evidence.readmePath);
  paths.push(...analysis.evidence.docs);
  paths.push(...analysis.evidence.tests);
  if (analysis.evidence.scripts.length > 0) paths.push('package.json');
  return [...new Set(paths)];
}

function draftShortPost(analysis) {
  const evidence = proofPaths(analysis).slice(0, 3);
  if (evidence.length === 0 || analysis.claims.length === 0) {
    return `${analysis.name} has no repository evidence ready for launch claims.`;
  }
  if (!analysis.description) {
    return `${analysis.name} has repository evidence available. Evidence: ${evidence.join(', ')}.`;
  }
  return `${analysis.name} is ready to try locally: ${normalizeSentence(analysis.description)} Evidence: ${evidence.join(', ')}.`;
}

function draftTechnicalPost(analysis) {
  if (analysis.claims.length === 0) {
    return `No evidence-backed launch brief is available for ${analysis.name} yet.`;
  }
  const demoFlow = analysis.demoCommands.length > 0
    ? `, with demo flow: ${analysis.demoCommands.join(' && ')}`
    : '';
  return `Built a repo-grounded launch brief for ${analysis.name}. The current evidence supports ${analysis.claims.length} claim(s)${demoFlow}.`;
}

async function listFiles(root) {
  const files = [];
  const warnings = [];
  const pending = [{ relative: '', depth: 0 }];
  let truncated = false;
  while (pending.length && !truncated) {
    const { relative, depth } = pending.pop();
    const entries = await readdir(path.join(root, relative));
    for (const entry of entries) {
      const child = path.join(relative, entry);
      const info = await lstat(path.join(root, child));
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory() && !SCAN_EXCLUDED_DIRECTORIES.has(entry)) {
        if (depth >= MAX_SCAN_DEPTH) {
          truncated = true;
          break;
        }
        pending.push({ relative: child, depth: depth + 1 });
      } else if (info.isFile()) {
        if (files.length >= MAX_SCAN_FILES) {
          truncated = true;
          break;
        }
        files.push(child.replaceAll(path.sep, '/'));
      }
    }
  }
  if (truncated) warnings.push(`Repository scan limit reached (maximum depth ${MAX_SCAN_DEPTH}, ${MAX_SCAN_FILES} files); evidence may be incomplete.`);
  return { files: files.sort(), warnings };
}

async function readJson(file) {
  try {
    return { value: JSON.parse(await readFile(file, 'utf8')), error: null };
  } catch (error) {
    return { value: null, error: error instanceof SyntaxError ? error.message : String(error) };
  }
}

async function readFirst(files, root, pattern) {
  const match = files.find((file) => pattern.test(path.basename(file)));
  return match ? { path: match, content: await readFile(path.join(root, match), 'utf8') } : null;
}

function inputError(message) {
  return new Error(`Invalid repository input: ${message}`);
}

function normalizeSentence(value) {
  return `${value.trim().replace(/[.!?]+$/, '')}.`;
}

function firstParagraph(markdown) {
  return markdown.split(/\n\s*\n/).map((part) => part.trim()).find((part) => part && !part.startsWith('#'));
}

function parseArgs(argv) {
  const args = { format: 'json' };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--include-history') {
      args.includeHistory = true;
    } else if (value === '--help' || value === '-h') {
      return { ...args, help: true };
    } else if (value === '--format') {
      if (args.formatSpecified) throw cliError('duplicate option "--format"');
      args.formatSpecified = true;
      const format = argv[index + 1];
      if (!format || format.startsWith('-')) throw cliError('missing value for --format');
      args.format = format;
      index += 1;
    } else if (value.startsWith('-')) {
      throw cliError(`unknown option "${value}"`);
    } else if (!args.repoDir) {
      args.repoDir = value;
    } else {
      throw cliError(`unexpected argument "${value}"`);
    }
  }
  return args;
}

function cliError(message) {
  return new Error(`${message}\n${CLI_USAGE}`);
}
