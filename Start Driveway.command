#!/bin/zsh
# Double-click in Finder to start Driveway (opens in Terminal).
# Close the window or press Ctrl+C to stop. The drive is only read, never changed.
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
[ -d web/dist ] || npm run build
npm start
echo
read -k1 "?Press any key to close."
