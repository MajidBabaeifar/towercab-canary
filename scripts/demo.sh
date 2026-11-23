#!/usr/bin/env bash
# A scratch world to try Babysitter with fake agents: a local intents repo, a local app repo, and a few
# intents at different autonomy levels. Usage: scripts/demo.sh [dir]; then npm run start:fake -- --config <dir>/config.json
set -euo pipefail
dir=$(realpath -m "${1:-.data/demo}")
rm -rf "$dir" && mkdir -p "$dir"
cd "$dir"
g() { git -c user.name=owner -c user.email=owner@localhost "$@"; }
for r in intents app; do
  g init -q --bare -b main "$r.git"
  g clone -q "$r.git" "$r" 2>/dev/null
  (cd "$r" && g checkout -q -b main && echo "# $r" > README.md && g add -A && g commit -q -m init && g push -q origin main)
done
intent() { # file autonomy title short
  cat > "intents/intents/$1.md" <<EOF
---
title: $3
repo: app
autonomy: $2
short: $4
kind: ${5:-feature}
---

$3. People should see it on the home page, and it must work on a phone.
EOF
}
mkdir -p intents/intents
intent weather a1 "Show today's weather on the home page" "Home weather"
intent login-bug a2 "Fix the login page losing the email on a wrong password" "Login email bug" bug
intent dark-mode a3 "Add a dark mode that follows the system setting" "Dark mode"
intent footer a4 "Add the company address to the footer" "Footer address" chore
(cd intents && g add -A && g commit -q -m "intents" && g push -q origin main)
cat > config.json <<EOF
{
  "dataDir": "$dir/data",
  "port": 4317,
  "intents": { "path": "$dir/intents.git" },
  "pollSeconds": 5,
  "startExisting": true,
  "repos": [{ "name": "app", "path": "$dir/app.git", "watch": "true", "watchMinutes": 1, "watchEverySeconds": 15 }]
}
EOF
echo "Demo ready. Run: npm run start:fake -- --config $dir/config.json"
