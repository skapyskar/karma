#!/usr/bin/env bash
# Read-only observations of the installed app; never resets stats, starts the app,
# changes device settings, builds, installs, or captures chat/notification contents.
set -euo pipefail
label=${1:-sample}
samples=${2:-5}
interval=${3:-10}
package=com.karma.app
[[ "$label" =~ ^[a-zA-Z0-9_-]{1,48}$ && "$samples" =~ ^([1-9]|[1-5][0-9]|60)$ && "$interval" =~ ^([1-9]|[1-5][0-9]|60)$ ]] || { echo 'Usage: bash scripts/measure-rc5-resources.sh LABEL [samples:1-60] [interval:1-60]' >&2; exit 2; }
command -v adb >/dev/null
[[ "$(adb get-state)" == device ]] || { echo 'Connect and authorize exactly one device, or set ANDROID_SERIAL.' >&2; exit 1; }
# Exact package metadata only, not a device-wide package list.
printf 'label=%s package=%s samples=%s interval_seconds=%s\n' "$label" "$package" "$samples" "$interval"
adb shell dumpsys package "$package" | awk '/^[[:space:]]*versionCode=|^[[:space:]]*versionName=/{print}'
for ((i=1;i<=samples;i++)); do
  printf '\n=== sample %d at %s ===\n' "$i" "$(date -u +%FT%TZ)"
  # Only app-owned processes (renderer processes with other names are NOT included).
  adb shell ps -A -o PID,NAME | awk -v p="$package" '$2 == p || index($2,p ":") == 1 {print}'
  adb shell dumpsys meminfo "$package" | awk '/\*\* MEMINFO in pid|^[[:space:]]*(TOTAL PSS:|TOTAL RSS:|TOTAL SWAP PSS:|Native Heap:|Java Heap:|Graphics:|Private Other:|System:|TOTAL[[:space:]])/{print}'
  printf 'CPU (dumpsys recent observation, not interval utilization):\n'
  adb shell dumpsys cpuinfo | awk -v p="$package" '{for(i=1;i<=NF;i++) if ($i ~ /^[0-9]+\//) {name=$i; sub(/^[0-9]+\//,"",name); sub(/:$/,"",name); if(name==p || index(name,p ":")==1) print; break}}'
  if ((i<samples)); then sleep "$interval"; fi
done
