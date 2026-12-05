#!/usr/bin/env python3
# A synthetic stand-in for a hand-installed Codex notifier: it hands the
# Codex payload to each command below.
import os, subprocess, sys
COMMANDS = [[["/usr/local/bin/notifier", "--from-codex"], {"NOTIFIER_CHANNEL": "fixture"}], [["tacendum", "notify", "--hook", "codex", "--account", "fixture-one"], {"FIXTURE_FLAG": "1"}]]
for argv, env in COMMANDS:
    subprocess.run(argv + sys.argv[1:], env={**os.environ, **env}, check=False)
