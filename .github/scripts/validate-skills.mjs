// Checks the agent skills in skills/ against the Agent Skills spec and against Studio: the commands
// and SDK versions they name have to be the ones in this repository.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const skillsRoot = join(root, 'skills');
const problems = [];

const { dependencies } = JSON.parse(readFileSync(join(root, 'studio/package.json'), 'utf8'));
const commands = JSON.parse(
  execFileSync('pnpm', ['--silent', 'studio', 'list', '--json'], { cwd: root, encoding: 'utf8' })
);
const commandNames = new Set(commands.map(({ name }) => name));
const products = [...new Set(commands.map(({ product }) => product))];

const MAX_LINES = 500;
const LINK = /\]\((?!https?:|#)([^)#]+)/g;
const SDK_VERSION = /(@meteora-ag\/[a-z0-9-]+)@(\d[\w.-]*)/g;
const CODE = /`([^`\n]+)`/g;
const FENCE = /```[\s\S]*?```/g;
const COMMAND = new RegExp(
  `(?<![\\w/@.-])(?:${products.join('|')})(?:-[a-z0-9]+)+(?![\\w./-])`,
  'g'
);

function checkFrontmatter(skill, text) {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  if (!frontmatter) {
    problems.push(`${skill}/SKILL.md has no frontmatter`);
    return;
  }
  const field = (name) =>
    new RegExp(`^${name}: *"?(.*?)"?$`, 'm').exec(frontmatter)?.[1]?.trim() ?? '';
  if (field('name') !== skill || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill)) {
    problems.push(`${skill}: the name has to be kebab-case and equal to the folder`);
  }
  const { length } = field('description');
  if (length === 0 || length > 1024) {
    problems.push(
      `${skill}: the description has ${length} characters, expected 1 to 1024 on one line`
    );
  }
}

function checkFile(file) {
  const text = readFileSync(file, 'utf8');
  const report = (problem) => problems.push(`${relative(root, file)}: ${problem}`);

  for (const [, target] of text.matchAll(LINK)) {
    if (!existsSync(resolve(dirname(file), target))) {
      report(`broken link ${target}`);
    }
  }
  for (const [, name, version] of text.matchAll(SDK_VERSION)) {
    const expected = dependencies[name]?.replace(/^[\^~]/, '');
    if (version !== expected) {
      report(`names ${name}@${version}, Studio uses ${expected ?? 'no such package'}`);
    }
  }
  const code = [
    ...(text.match(FENCE) ?? []),
    ...[...text.replace(FENCE, '').matchAll(CODE)].map(([, inline]) => inline),
  ].join('\n');
  for (const [name] of code.matchAll(COMMAND)) {
    if (!commandNames.has(name) && !products.includes(name)) {
      report(`names the command ${name}, which Studio does not have`);
    }
  }
}

const skills = readdirSync(skillsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(skillsRoot, entry.name, 'SKILL.md')))
  .map(({ name }) => name);

for (const skill of skills) {
  const text = readFileSync(join(skillsRoot, skill, 'SKILL.md'), 'utf8');
  checkFrontmatter(skill, text);
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) {
    problems.push(`${skill}/SKILL.md has ${lines} lines, expected at most ${MAX_LINES}`);
  }
  readdirSync(join(skillsRoot, skill), { recursive: true })
    .filter((path) => path.endsWith('.md'))
    .forEach((path) => checkFile(join(skillsRoot, skill, path)));
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${skills.length} skill, ${commandNames.size} commands: no problems`);
