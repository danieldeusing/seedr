#!/usr/bin/env node
// Runs one eval: every variant N times, each run in a fresh copy of the repo, then grades and scores.
//   node eval.mjs <eval-dir> [--runs 5] [--jobs 1] [--timeout 900] [--label <text>] [--variant <name>]... [--out <dir>]
// The eval folder holds:
//   prompt.md           the request, as a user writes it (never the rule)
//   repo/               the state every run starts from
//   variants/<name>/    files copied over the repo for that variant (for example AGENTS.md)
//   agent.sh            starts the agent (run with sh): cwd = the copy, prompt on stdin, transcript on stdout
//   graders/            scripts (.sh, .mjs, .js, .py, or any executable), called as
//                       <grader> <workdir> <transcript> <eval-dir>; exit 0 = pass
//   scores.tsv          one row per variant and call (the runner appends it)
// Needs Node 18 or newer and git. No dependencies.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? fallback : args[i + 1]
}
const evalDir = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : null
for (const part of ['prompt.md', 'repo', 'variants', 'agent.sh', 'graders']) {
  if (!evalDir || !existsSync(join(evalDir, part))) {
    console.error(evalDir ? `Missing ${join(evalDir, part)}` : 'Usage: eval.mjs <eval-dir> [--runs 5] [--jobs 1] [--timeout 900] [--label <text>] [--variant <name>]... [--out <dir>]')
    process.exit(2)
  }
}
const runs = Number(option('runs', 5))
const jobs = Number(option('jobs', 1))
const timeoutMs = Number(option('timeout', 900)) * 1000
const label = option('label', '')
const only = args.flatMap((a, i) => (a === '--variant' ? [args[i + 1]] : []))
const names = (dir) => readdirSync(join(evalDir, dir)).filter((n) => !n.startsWith('.')).sort()
const variants = names('variants').filter((v) => only.length === 0 || only.includes(v))
const graders = names('graders').filter((g) => statSync(join(evalDir, 'graders', g)).isFile())
// By extension, so that a copy that lost its executable bits still runs.
const INTERPRETER = { '.sh': 'sh', '.mjs': process.execPath, '.js': process.execPath, '.py': 'python3' }
const graderCommand = (g, rest) => {
  const file = join(evalDir, 'graders', g)
  const interpreter = INTERPRETER[extname(g)]
  return interpreter ? [interpreter, [file, ...rest]] : [file, rest]
}
// The copies live outside the eval folder, so the agent cannot read or edit the graders.
const out = resolve(option('out', mkdtempSync(join(tmpdir(), 'eval-'))))

// An agent CLI reads instruction files from every folder above its working directory.
for (let dir = out; dir !== dirname(dir); dir = dirname(dir)) {
  const seen = ['AGENTS.md', 'CLAUDE.md', '.claude'].filter((name) => existsSync(join(dir, name)))
  if (seen.length) console.error(`WARNING: ${dir} holds ${seen.join(', ')}: the runs below it are not isolated. Use an --out outside it.`)
}

function run(command, commandArgs, options) {
  return new Promise((done) => {
    const child = spawn(command, commandArgs, options)
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('error', () => done(127))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      done(signal ? 124 : code)
    })
  })
}

async function trial(variant, n) {
  const dir = join(out, variant, String(n))
  const work = join(dir, 'work')
  mkdirSync(dir, { recursive: true })
  cpSync(join(evalDir, 'repo'), work, { recursive: true })
  cpSync(join(evalDir, 'variants', variant), work, { recursive: true })
  const git = (...a) => spawnSync('git', ['-c', 'user.name=eval', '-c', 'user.email=eval@localhost', ...a], { cwd: work })
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')

  const transcript = join(dir, 'transcript.jsonl')
  const stdout = createWriteStream(transcript)
  const stderr = createWriteStream(join(dir, 'agent.err'))
  await Promise.all([stdout, stderr].map((s) => new Promise((ready) => s.on('open', ready))))
  const started = Date.now()
  const agent = spawn('sh', [join(evalDir, 'agent.sh')], { cwd: work, stdio: ['pipe', stdout, stderr] })
  agent.stdin.on('error', () => {})
  agent.stdin.end(readFileSync(join(evalDir, 'prompt.md')))
  const timer = setTimeout(() => agent.kill('SIGKILL'), timeoutMs)
  const exit = await new Promise((done) => {
    agent.on('error', () => done(127))
    agent.on('close', (code, signal) => done(signal ? 124 : code))
  })
  clearTimeout(timer)

  const grade = { variant, run: n, seconds: Math.round((Date.now() - started) / 1000), agentExit: exit, checks: {} }
  // An agent that did not finish gives no verdict on the rule: it is a crash, not a fail.
  if (exit !== 0) grade.status = 'crash'
  else {
    for (const grader of graders) {
      const log = createWriteStream(join(dir, `${grader}.log`))
      await new Promise((ready) => log.on('open', ready))
      grade.checks[grader] = (await run(...graderCommand(grader, [work, transcript, evalDir]), { stdio: ['ignore', log, log] })) === 0
    }
    grade.status = Object.values(grade.checks).every(Boolean) ? 'pass' : 'fail'
  }
  writeFileSync(join(dir, 'grade.json'), `${JSON.stringify(grade, null, 2)}\n`)
  console.error(`${variant} #${n}: ${grade.status} (${grade.seconds}s)${grade.status === 'fail' ? ` — failed: ${graders.filter((g) => !grade.checks[g]).join(', ')}` : ''}`)
  return grade
}

const queue = variants.flatMap((v) => Array.from({ length: runs }, (_, i) => [v, i + 1]))
const grades = []
await Promise.all(
  Array.from({ length: jobs }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) grades.push(await trial(...next))
  }),
)

const scoresFile = join(evalDir, 'scores.tsv')
const history = existsSync(scoresFile)
  ? readFileSync(scoresFile, 'utf8').trim().split('\n').slice(1).map((line) => line.split('\t'))
  : []
if (!history.length) writeFileSync(scoresFile, 'date\tlabel\tvariant\tpasses\truns\tcrashes\n')
console.log(`\n${'variant'.padEnd(20)}score   crashes  before  change`)
for (const variant of variants) {
  const mine = grades.filter((g) => g.variant === variant)
  const passes = mine.filter((g) => g.status === 'pass').length
  const crashes = mine.filter((g) => g.status === 'crash').length
  const graded = mine.length - crashes
  const last = history.filter((row) => row[1] === label && row[2] === variant).pop()
  const rate = graded ? passes / graded : null
  const lastRate = last && Number(last[4]) ? Number(last[3]) / Number(last[4]) : null
  const change = rate === null || lastRate === null ? '' : rate < lastRate ? 'REGRESSION' : rate > lastRate ? 'improvement' : 'no change'
  console.log(`${variant.padEnd(20)}${`${passes}/${graded}`.padEnd(8)}${String(crashes).padEnd(9)}${(last ? `${last[3]}/${last[4]}` : '-').padEnd(8)}${change}`)
  appendFileSync(scoresFile, `${new Date().toISOString().slice(0, 10)}\t${label}\t${variant}\t${passes}\t${graded}\t${crashes}\n`)
}
console.log(`\nRuns: ${out}\nScores: ${scoresFile}`)
