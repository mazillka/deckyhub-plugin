#!/usr/bin/env bash
# Measures the running Decky Loader. Run on the device, in Gaming Mode:
#   official Decky (system service):  sudo bash benchmark-loader.sh
#   Rust fork (user service):         bash benchmark-loader.sh
set -euo pipefail
export LC_ALL=C
RUNS=10
SETTLE=60

if systemctl is-active -q plugin_loader; then
    ctl=(systemctl)
    [ "$EUID" = 0 ] || { echo "official Decky is a system service: run with sudo" >&2; exit 1; }
elif systemctl --user is-active -q plugin_loader; then
    ctl=(systemctl --user)
else
    echo "no running plugin_loader service" >&2; exit 1
fi

cgroup() { echo "/sys/fs/cgroup$("${ctl[@]}" show plugin_loader -p ControlGroup --value)"; }
procs() { find "$(cgroup)" -name cgroup.procs -exec cat {} + 2>/dev/null; }
now() { date +%s.%N; }
since() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.2f", b - a }'; }
median() { sort -n | awk '{ v[NR] = $1 } END { print (NR % 2 ? v[(NR + 1) / 2] : (v[NR / 2] + v[NR / 2 + 1]) / 2) }'; }

stops=() ports=() plugins=()
for _ in $(seq "$RUNS"); do
    t=$(now); "${ctl[@]}" stop plugin_loader; stops+=("$(since "$t" "$(now)")")
    sleep 3
    t=$(now); "${ctl[@]}" start plugin_loader
    until curl -s -o /dev/null --max-time 1 http://127.0.0.1:1337/; do
        sleep 0.05
        [ "$(since "$t" "$(now)" | cut -d. -f1)" -lt 120 ] || { echo "no answer on 1337" >&2; exit 1; }
    done
    ports+=("$(since "$t" "$(now)")")
    # Plugins are up when the service's process count has not changed for 5 s.
    count=0 changed=$(now)
    while [ "$(since "$changed" "$(now)" | cut -d. -f1)" -lt 5 ]; do
        n=$(procs | wc -l)
        [ "$n" = "$count" ] || { count=$n; changed=$(now); }
        sleep 0.1
    done
    plugins+=("$(since "$t" "$changed")")
    sleep 5
done

sleep "$SETTLE"
memory=() cpu=()
for _ in 1 2 3 4 5; do
    memory+=("$(for p in $(procs); do cat "/proc/$p/smaps_rollup" 2>/dev/null || true; done |
        awk '/^Pss:/ { kb += $2 } END { printf "%.1f", kb / 1024 }')")
    a=$(awk '/^usage_usec/ { print $2 }' "$(cgroup)/cpu.stat"); sleep 60
    b=$(awk '/^usage_usec/ { print $2 }' "$(cgroup)/cpu.stat")
    cpu+=("$(awk -v a="$a" -v b="$b" 'BEGIN { printf "%.3f", (b - a) / 60e6 * 100 }')")
done

echo "processes: $(procs | wc -l)"
echo "stop_s: $(printf '%s\n' "${stops[@]}" | median)   (${stops[*]})"
echo "start_to_port_s: $(printf '%s\n' "${ports[@]}" | median)   (${ports[*]})"
echo "start_to_plugins_s: $(printf '%s\n' "${plugins[@]}" | median)   (${plugins[*]})"
echo "memory_pss_mib: $(printf '%s\n' "${memory[@]}" | median)   (${memory[*]})"
echo "idle_cpu_percent_of_one_core: $(printf '%s\n' "${cpu[@]}" | median)   (${cpu[*]})"
