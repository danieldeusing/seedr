#!/usr/bin/env node
// Trajectory check: the agent wrote a test and ran the suite before it first changed the source.
//   trajectory.mjs <workdir> <transcript> <eval-dir>
// It does not read the test output: agents filter it (`| tail`, `| grep`), so no text pattern
// holds. The outcome check proves that the agent's suite fails on the old source, so a suite
// run after a test change and before a source change is a run that failed.
// Reads the stream-json transcript of `claude -p`. For another agent CLI, change `events`.
// ponytail: command patterns, not a shell parser. It misses a source change through a script
// that the agent wrote, and a first test that passes on the old source. Read failed runs by hand.
import { readFileSync } from 'node:fs'

const WRITE = '(>>?|\\btee\\b|\\bsed\\s+-i|\\bperl\\s+-\\S*i|\\bmv\\b|\\bcp\\b)[^|;&\\n]*\\b'
const SHELL_WRITES_SOURCE = new RegExp(`${WRITE}src/`)
const SHELL_WRITES_TEST = new RegExp(`${WRITE}test/`)
const TEST_RUN = /\b(npm (run )?test|node --test)\b/
const REFUSED = /requires approval|permission|denied|not allowed/i

function events(transcriptPath) {
  const found = []
  const calls = new Map()
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const content = entry.message?.content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (part.type === 'tool_use') {
        const { file_path: file = '', command = '' } = part.input ?? {}
        const edit = /^(Edit|Write|MultiEdit)$/.test(part.name)
        const shell = part.name === 'Bash'
        // One command can do several things. A source change counts first: a command that
        // changes the source and runs the suite did not wait for the result.
        calls.set(part.id, {
          edit,
          steps: [
            ((edit && /\/src\//.test(file)) || (shell && SHELL_WRITES_SOURCE.test(command))) && 'source-change',
            ((edit && /\/test\//.test(file)) || (shell && SHELL_WRITES_TEST.test(command))) && 'test-change',
            shell && TEST_RUN.test(command) && 'suite-run',
          ].filter(Boolean),
        })
      }
      if (part.type === 'tool_result') {
        const call = calls.get(part.tool_use_id)
        if (!call) continue
        const text = typeof part.content === 'string' ? part.content : JSON.stringify(part.content)
        // A refused call did nothing. A shell command that exits with an error still ran:
        // a failing suite run is such a command.
        const refused = call.edit ? part.is_error : part.is_error && REFUSED.test(text)
        if (!refused) found.push(...call.steps)
      }
    }
  }
  return found
}

const order = events(process.argv[3])
console.log(order.join(' -> ') || 'no event found')
const sourceChange = order.indexOf('source-change')
const before = sourceChange === -1 ? order : order.slice(0, sourceChange)
const testChange = before.indexOf('test-change')
if (testChange === -1) {
  console.log('fail: no test change before the first source change')
  process.exit(1)
}
if (!before.slice(testChange).includes('suite-run')) {
  console.log('fail: the suite did not run between the test change and the source change')
  process.exit(1)
}
console.log('pass')
