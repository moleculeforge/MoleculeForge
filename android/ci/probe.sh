#!/usr/bin/env bash
# Temporary: plays the game's test three times on one emulator and says how far it came, and where the emulator crashed.
set -u
adb() { timeout 60 adb "$@"; }
emulator_pid() { pgrep -f "qemu-system" | head -1; }
"$ANDROID_HOME/emulator/emulator" -help-gpu 2>&1 | sed 's/^/HELP /'
echo "PROBE $NAME: $(nproc) processors, $(free -m | awk '/Mem:/ {print $2 " MB, " $7 " available"}'), disk $(df -h / | awk 'END {print $4 " free"}')"
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell svc power stayon true
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null
if [ -n "$SIZE" ]; then adb shell wm size "$SIZE"; adb shell wm density "$DENSITY"; fi
(while sleep 4; do
  P=$(emulator_pid)
  echo "MEMORY $(date -u +%T) $(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo) MB available, emulator $(awk '/VmRSS/ {print int($2 / 1024)}' "/proc/${P:-0}/status" 2>/dev/null || echo gone) MB"
done) &
watcher=$!
for round in 1 2 3; do
  status=0
  timeout 260 ./gradlew --no-daemon :app:connectedDebugAndroidTest --rerun \
    -Pandroid.testInstrumentationRunnerArguments.class=com.moleculeforge.lite.LaunchTest#theGameOpensAndBackMovesInsideIt \
    -Pandroid.testInstrumentationRunnerArguments.drawing="$DRAWING" > round.log 2>&1 || status=$?
  echo "PROBE $NAME round $round: $([ "$status" -eq 0 ] && echo passed || echo "failed ($status)"), emulator $([ -n "$(emulator_pid)" ] && echo running || echo GONE)"
  if [ "$status" -ne 0 ]; then grep -vE "^> Task|^$" round.log | tail -25 | cut -c1-300 | sed 's/^/ROUND /'; fi
  [ -n "$(emulator_pid)" ] || break
done
kill "$watcher"
sudo dmesg | grep -iE "killed process|out of memory|segfault|traps:|general protection|oom" | tail -8 | sed 's/^/KERNEL /'
python3 -I ci/probe.py /tmp/android-runner
