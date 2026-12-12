#!/bin/sh
# The agent under test. The runner starts it in the fresh copy of the repo, with the prompt on
# stdin, and saves its stdout as the transcript. Change the model with EVAL_MODEL.
# The three isolation flags keep the user's settings, MCP servers and skills out of the run.
exec claude -p \
  --model "${EVAL_MODEL:-sonnet}" \
  --permission-mode acceptEdits \
  --allowedTools "Bash(npm *)" "Bash(node *)" \
  --setting-sources project --strict-mcp-config --disable-slash-commands \
  --no-session-persistence \
  --output-format stream-json --verbose
