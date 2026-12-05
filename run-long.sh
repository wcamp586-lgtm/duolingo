#!/usr/bin/env bash
# 多邻国法语长跑驱动：run-long.sh <总分钟数> <起始单元>
# 循环到总截止时间，每段最多 300 分钟；按退出码决定继续/重启/停止。
# 退出码约定：0 正常；10 节点级阻塞；20 账号安全类；30 停滞看门狗；其它为非预期。
# 不用 set -e；trap EXIT 保证任何退出都发通知（原因/退出码/最后结算/日志路径）。
set -u -o pipefail
PROJ="/Users/fengzhao/Projects/duolingo"
TOTAL_MIN="${1:-}"
FROM_UNIT="${2:-}"
SELF_TEST="${3:-}"

usage() { echo "用法：run-long.sh <1-1440 总分钟数> <起始单元> [--self-test]"; }

# ---------- 决策函数（可离线自测） ----------
# 入参：段退出码、本段最后一个 ENTRY 节点键、上一次阻塞节点键
# 输出：continue | restart-same | stop:<reason>
decide_next() {
  local code="$1" node="$2" prev="$3"
  case "$code" in
    0) echo continue ;;
    20) echo "stop:security" ;;
    10|30)
      if [ -n "$node" ] && [ "$node" = "$prev" ]; then
        echo "stop:same-node-blocked-twice"
      else
        echo restart-same
      fi ;;
    *) echo "stop:unexpected-exit-$code" ;;
  esac
}

# 启动检查：日志里必须同时有 RUN_START 和第一条 ENTRY 才算跑起来
startup_ready() {
  local l="$1"
  [ -n "$l" ] && [ -f "$l" ] 2>/dev/null || return 1
  grep -q '^RUN_START' "$l" 2>/dev/null || return 1
  grep -q '^ENTRY' "$l" 2>/dev/null || return 1
  return 0
}

# 停止原因 → 驱动退出码（对照表见 RUNBOOK.md）
# 0 跑满；10 同一阻塞两次；20 账号安全；31 启动检查失败；32 profile 被占；33 段异常退出；1 预检失败
rc_for_stop() {
  case "$1" in
    time-up|done) echo 0 ;;
    same-node-blocked-twice) echo 10 ;;
    security) echo 20 ;;
    startup-check-failed) echo 31 ;;
    profile-busy-before-start|profile-busy-between-segments) echo 32 ;;
    unexpected-exit-*) echo 33 ;;
    short-segments) echo 34 ;;
    restart-limit) echo 35 ;;
    no-system-chrome) echo 1 ;;
    *) echo 1 ;;
  esac
}

# 启动期网络退避：第 1/2/3 次分别 2/5/10 分钟（RUN_LONG_BACKOFF_SCALE 只给测试缩短用）。
backoff_for() {
  local base
  case "${1:-1}" in
    1) base=120 ;;
    2) base=300 ;;
    *) base=600 ;;
  esac
  echo $(( base * ${RUN_LONG_BACKOFF_SCALE:-1} ))
}

# 启动失败归类：账号安全类（403/429/验证码/登录）→ security，绝不重试；net::ERR_* → network 可退避重试。
startup_failure_kind() { # 段日志 段输出
  local logf="${1:-}" outf="${2:-}" text
  text=$( { [ -n "$logf" ] && [ -f "$logf" ] && cat "$logf"; [ -n "$outf" ] && [ -f "$outf" ] && cat "$outf"; } 2>/dev/null )
  if printf '%s' "$text" | grep -qE 'HTTP (403|429)|验证码|登录失效|restriction'; then
    echo security; return
  fi
  if printf '%s' "$text" | grep -qE 'net::ERR_'; then
    echo network; return
  fi
  echo other
}

# 重启保护：整轮最多重启 12 次；连续 2 段各自跑不到 5 分钟就停（防止「起来就死」的循环）。
restart_guard() { # restarts shortStreak
  if [ "${2:-0}" -ge 2 ]; then echo "stop:short-segments"; return; fi
  if [ "${1:-0}" -gt 12 ]; then echo "stop:restart-limit"; return; fi
  echo ok
}

# 阻塞键解析：取段日志最后一条 BLOCK_KEY，拼成 <节点id>@<状态>；没有就返回空。
block_key_from_log() {
  local f="$1"
  [ -n "$f" ] && [ -f "$f" ] || { printf ''; return 0; }
  grep '^BLOCK_KEY ' "$f" 2>/dev/null | tail -1 | sed -n 's/.* node=\([^ ]*\) state=\([^ ]*\).*/\1@\2/p'
}

# 运行副本保护：只有非副本进程（RUN_LONG_COPY != 1）才复制自己，副本内不再复制。
needs_copy() { [ "${1:-0}" != "1" ]; }

if [ "$SELF_TEST" = "--self-test" ]; then
  fail=0
  check() { # name expected actual
    if [ "$2" = "$3" ]; then echo "  ✓ $1"; else echo "  ✗ $1 -> got $3 want $2"; fail=1; fi
  }
  check "0 且有时间 → continue" continue "$(decide_next 0 s3u96l12 '')"
  check "10 新节点 → restart-same" restart-same "$(decide_next 10 s3u95l9 s3u96l12)"
  check "10 同一节点两次 → stop" stop:same-node-blocked-twice "$(decide_next 10 s3u96l12 s3u96l12)"
  check "30 新节点 → restart-same" restart-same "$(decide_next 30 s3u95l9 s3u96l12)"
  check "30 同一节点两次 → stop" stop:same-node-blocked-twice "$(decide_next 30 s3u96l12 s3u96l12)"
  check "同一节点但状态推进（node@state 变了）→ restart-same" restart-same "$(decide_next 10 e302c@legendary e302c@passed)"
  check "20 → 立即停" stop:security "$(decide_next 20 s3u96l12 '')"
  check "20 即使节点不同也立即停" stop:security "$(decide_next 20 s3u97l1 s3u96l12)"
  check "未知退出码 → 停" stop:unexpected-exit-1 "$(decide_next 1 s3u96l12 '')"
  tmpd=$(mktemp -d)
  printf 'BLOCK_KEY pos=s3u99l12 node=e302c state=passed finished=0/1 reason=unit-unverified\n' > "$tmpd/block.log"
  printf 'ENTRY s3u99l0 x → /lesson\n' > "$tmpd/noblock.log"
  check "阻塞键取自 BLOCK_KEY 的 node@state" e302c@passed "$(block_key_from_log "$tmpd/block.log")"
  check "没有 BLOCK_KEY 时阻塞键为空（回退位置键）" "" "$(block_key_from_log "$tmpd/noblock.log")"
  printf 'RUN_START x\n' > "$tmpd/only-start.log"
  printf 'RUN_START x\nENTRY s3u96l0 ...\n' > "$tmpd/ready.log"
  : > "$tmpd/empty.log"
  check "启动检查：只有 RUN_START 不算就绪" fail "$(startup_ready "$tmpd/only-start.log" && echo ok || echo fail)"
  check "启动检查：RUN_START+ENTRY 算就绪" ok "$(startup_ready "$tmpd/ready.log" && echo ok || echo fail)"
  check "启动检查：空文件不算就绪" fail "$(startup_ready "$tmpd/empty.log" && echo ok || echo fail)"
  check "启动检查：3 分钟内无 ENTRY 判失败（由循环停止）" fail "$(startup_ready "$tmpd/only-start.log" && echo ok || echo fail)"
  check "退出码：跑满 time-up → 0" 0 "$(rc_for_stop time-up)"
  check "退出码：同一阻塞两次 → 10" 10 "$(rc_for_stop same-node-blocked-twice)"
  check "退出码：账号安全 → 20" 20 "$(rc_for_stop security)"
  check "退出码：启动检查失败 → 31" 31 "$(rc_for_stop startup-check-failed)"
  check "退出码：profile 被占 → 32" 32 "$(rc_for_stop profile-busy-between-segments)"
  check "退出码：段异常退出 → 33" 33 "$(rc_for_stop unexpected-exit-7)"
  check "退出码：连续短段 → 34" 34 "$(rc_for_stop short-segments)"
  check "退出码：重启上限 → 35" 35 "$(rc_for_stop restart-limit)"
  check "重启保护：第 12 次重启仍允许" ok "$(restart_guard 12 0)"
  check "重启保护：第 13 次重启 → 停" stop:restart-limit "$(restart_guard 13 0)"
  check "重启保护：连续 2 段 < 5 分钟 → 停" stop:short-segments "$(restart_guard 2 2)"
  check "网络退避：第 1 次 120s" 120 "$(RUN_LONG_BACKOFF_SCALE=1 backoff_for 1)"
  check "网络退避：第 2 次 300s" 300 "$(RUN_LONG_BACKOFF_SCALE=1 backoff_for 2)"
  check "网络退避：第 3 次 600s" 600 "$(RUN_LONG_BACKOFF_SCALE=1 backoff_for 3)"
  printf 'BLOCKED page.goto: net::ERR_CONNECTION_CLOSED at https://www.duolingo.com/learn\n' > "$tmpd/net.log"
  printf 'BLOCKED 关键请求 HTTP 429 too_many_requests\n' > "$tmpd/sec.log"
  printf 'BLOCKED 未收到已登录账号的课程进度\n' > "$tmpd/other.log"
  check "启动失败归类：net::ERR_* → network" network "$(startup_failure_kind "$tmpd/net.log" "")"
  check "启动失败归类：HTTP 429 → security（不重试）" security "$(startup_failure_kind "$tmpd/sec.log" "")"
  check "启动失败归类：其它 → other" other "$(startup_failure_kind "$tmpd/other.log" "")"
  check "首次启动需要复制到 runs/" ok "$(needs_copy 0 && echo ok || echo fail)"
  check "副本内 RUN_LONG_COPY=1 不再复制自己" fail "$(needs_copy 1 && echo ok || echo fail)"
  rm -rf "$tmpd"
  exit $fail
fi

if ! [ "${TOTAL_MIN:-x}" -gt 0 ] 2>/dev/null || [ "${TOTAL_MIN:-0}" -gt 1440 ]; then
  usage; exit 2
fi
if ! [ "${FROM_UNIT:-x}" -ge 0 ] 2>/dev/null; then
  usage; exit 2
fi

cd "$PROJ" || exit 2
export PATH="$HOME/.local/nodejs/bin:$PATH"

TS=$(date +%Y%m%d-%H%M%S)
DEADLINE=$(( $(date +%s) + TOTAL_MIN * 60 ))
STOP_REASON=""
EXIT_CODE=0
RESTARTS=0
SHORT_STREAK=0
NET_RETRIES=0
LAST_NODE=""
SEG_INDEX=0
LAST_SETTLEMENT=""
SEG_LOG=""
CHILD_PID=""

log() { echo "[$(date '+%F %T')] $*"; }
# 通知三件套：系统通知 + 停止标记文件 + 声音，任何一个失效其余仍可确认。
notify() {
  local msg="$1"
  osascript -e "display notification \"$msg\" with title \"duolingo 长跑\"" >/dev/null 2>&1
  local osa=$?
  if [ -f /System/Library/Sounds/Glass.aiff ]; then
    afplay /System/Library/Sounds/Glass.aiff >/dev/null 2>&1 &
  else
    say "多邻国长跑结束" >/dev/null 2>&1 &
  fi
  log "NOTIFY osascript_rc=$osa msg=$msg"
}

# 停止标记文件：正式停止和通知实测共用同一段代码
write_marker() {
  local rc="$1"
  [ -n "$LAST_SETTLEMENT" ] || LAST_SETTLEMENT="(无)"
  MARKER_FILE="$PROJ/STOPPED-$TS.txt"
  {
    echo "reason=${STOP_REASON:-unknown}"
    echo "rc=$rc"
    echo "at=$(date '+%F %T')"
    echo "segs=$SEG_INDEX"
    echo "lastSettlement=$LAST_SETTLEMENT"
    echo "master=$MASTER"
  } > "$MARKER_FILE" 2>/dev/null
}

# 通知实测：不复制副本、不启动刷课，直接走和真实停止完全相同的路径（STOPPED 标记 + 系统通知 + 提示音）。
if [ "$SELF_TEST" = "--notify-test" ]; then
  MASTER="$PROJ/auto-long-notify-test-$TS.log"
  exec >>"$MASTER" 2>&1
  LAST_SETTLEMENT="(notify-test 无结算)"
  STOP_REASON="notify-test"
  write_marker 0
  log "NOTIFY_TEST marker=$MARKER_FILE"
  notify "这是长跑停止通知的实测消息（测试，不会刷课）"
  exit 0
fi

# 运行副本：先把本脚本复制到 runs/ 再执行副本，运行期间修改源文件不影响本次运行。
if needs_copy "${RUN_LONG_COPY:-0}"; then
  SRC=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
  mkdir -p "$PROJ/runs" || exit 2
  COPY_TS=$(date +%Y%m%d-%H%M%S)
  RUN_COPY="$PROJ/runs/run-long-$COPY_TS.sh"
  cp "$SRC" "$RUN_COPY" || exit 2
  RUN_LONG_COPY=1 exec bash "$RUN_COPY" "$TOTAL_MIN" "$FROM_UNIT" "${SELF_TEST:-}"
fi

MASTER="$PROJ/auto-long-$TS.log"
exec >>"$MASTER" 2>&1

on_exit() {
  local rc=$?
  write_marker "$rc"
  local marker="$MARKER_FILE"
  log "DRIVER_EXIT rc=$rc reason=${STOP_REASON:-unknown} lastSettlement=$LAST_SETTLEMENT master=$MASTER marker=$marker"
  notify "长跑结束：${STOP_REASON:-unknown}（rc=$rc）日志 $(basename "$MASTER")"
  [ -n "$CHILD_PID" ] && kill -0 "$CHILD_PID" 2>/dev/null && kill "$CHILD_PID" 2>/dev/null
}
trap on_exit EXIT
trap 'STOP_REASON="signal-SIGINT"; exit 130' INT
trap 'STOP_REASON="signal-SIGTERM"; exit 143' TERM

if [ ! -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  STOP_REASON="no-system-chrome"; log "PREFLIGHT_FAIL no chrome"; exit 1
fi
if pgrep -f 'duolingo/profile' >/dev/null 2>&1; then
  STOP_REASON="profile-busy-before-start"; EXIT_CODE=32; log "PREFLIGHT_FAIL profile busy"; exit 32
fi
caffeinate -dims -w $$ &
log "DRIVER_START totalMin=$TOTAL_MIN fromUnit=$FROM_UNIT deadline=$(date -r "$DEADLINE" '+%F %T')"

wait_profile_free() {
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    pgrep -f 'duolingo/profile' >/dev/null 2>&1 || return 0
    sleep 5
  done
  return 1
}

while :; do
  NOW=$(date +%s)
  REMAIN=$(( (DEADLINE - NOW) / 60 ))
  if [ "$REMAIN" -lt 1 ]; then STOP_REASON="time-up"; log "DRIVER_TIME_UP"; break; fi
  SEG=$(( REMAIN > 300 ? 300 : REMAIN ))
  SEG_INDEX=$(( SEG_INDEX + 1 ))
  log "SEG_START n=$SEG_INDEX min=$SEG fromUnit=$FROM_UNIT"

  SEG_START_TS=$(date +%s)
  SEG_OUT="/tmp/duo-long-seg-$TS-$SEG_INDEX.out"
  node run-french-cycle.js "$SEG" "$FROM_UNIT" >"$SEG_OUT" 2>&1 &
  CHILD_PID=$!

  SEG_LOG=""
  START_OK=0
  for _ in $(seq 1 36); do
    sleep 5
    if [ -z "$SEG_LOG" ]; then
      SEG_LOG=$(sed -n 's/^log=//p' "$SEG_OUT" 2>/dev/null | head -1)
    fi
    if startup_ready "$SEG_LOG"; then START_OK=1; break; fi
    kill -0 "$CHILD_PID" 2>/dev/null || break
  done
  if [ "$START_OK" -ne 1 ]; then
    kill "$CHILD_PID" 2>/dev/null
    wait "$CHILD_PID" 2>/dev/null
    CHILD_PID=""
    KIND=$(startup_failure_kind "$SEG_LOG" "$SEG_OUT")
    log "STARTUP_CHECK_FAIL segLog=${SEG_LOG:-none} kind=$KIND (3 分钟内没有 RUN_START+ENTRY)"
    if [ "$KIND" = "security" ]; then
      STOP_REASON="security"
      EXIT_CODE=$(rc_for_stop security)
      log "DECIDE security（启动期账号安全类，不重试）exitCode=$EXIT_CODE"
      break
    fi
    if [ "$KIND" = "network" ] && [ "$NET_RETRIES" -lt 3 ]; then
      NET_RETRIES=$((NET_RETRIES + 1))
      RESTARTS=$((RESTARTS + 1))
      GUARD=$(restart_guard "$RESTARTS" "$SHORT_STREAK")
      if [ "$GUARD" != "ok" ]; then
        STOP_REASON="${GUARD#stop:}"
        EXIT_CODE=$(rc_for_stop "$STOP_REASON")
        log "DECIDE $STOP_REASON restarts=$RESTARTS exitCode=$EXIT_CODE"
        break
      fi
      BACKOFF=$(backoff_for "$NET_RETRIES")
      [ "$BACKOFF" -lt $((REMAIN * 60)) ] || BACKOFF=$((REMAIN * 60))
      log "STARTUP_NET_RETRY n=$NET_RETRIES backoff=${BACKOFF}s restarts=$RESTARTS node=${CUR_NODE:-none}"
      notify "第 $SEG_INDEX 段启动遇网络错误，${BACKOFF} 秒后第 $NET_RETRIES 次重试"
      sleep "$BACKOFF"
      continue
    fi
    STOP_REASON="startup-check-failed"
    EXIT_CODE=$(rc_for_stop startup-check-failed)
    log "STARTUP_GIVE_UP kind=$KIND netRetries=$NET_RETRIES exitCode=$EXIT_CODE"
    notify "第 $SEG_INDEX 段 3 分钟没跑起来（kind=$KIND，网络重试 $NET_RETRIES 次），已停止"
    break
  fi
  log "SEG_RUNNING n=$SEG_INDEX log=$SEG_LOG"

  wait "$CHILD_PID"; CODE=$?
  SEG_SECS=$(( $(date +%s) - SEG_START_TS ))
  CHILD_PID=""
  LAST_SETTLEMENT=$(grep '^SETTLED ' "$SEG_LOG" 2>/dev/null | tail -1)
  LAST_ENTRY=$(grep '^ENTRY ' "$SEG_LOG" 2>/dev/null | tail -1)
  CUR_POS=$(printf '%s\n' "$LAST_ENTRY" | sed -n 's/^ENTRY \(s[0-9]*u[0-9]*l[0-9]*\).*/\1/p')
  # 阻塞键 = 节点 id + 阻塞时的节点状态（runner 打的 BLOCK_KEY）；状态推进了就算不同阻塞，重新计数。
  CUR_KEY=$(block_key_from_log "$SEG_LOG")
  CUR_NODE=${CUR_KEY:-${CUR_POS:-$LAST_NODE}}
  log "SEG_END n=$SEG_INDEX code=$CODE secs=$SEG_SECS node=${CUR_NODE:-none} key=${CUR_KEY:-none}"

  ACTION=$(decide_next "$CODE" "$CUR_NODE" "$LAST_NODE")
  case "$ACTION" in
    continue) log "DECIDE continue" ;;
    restart-same)
      RESTARTS=$((RESTARTS + 1))
      if [ "$SEG_SECS" -lt 300 ]; then SHORT_STREAK=$((SHORT_STREAK + 1)); else SHORT_STREAK=0; fi
      GUARD=$(restart_guard "$RESTARTS" "$SHORT_STREAK")
      if [ "$GUARD" != "ok" ]; then
        STOP_REASON="${GUARD#stop:}"
        EXIT_CODE=$(rc_for_stop "$STOP_REASON")
        log "DECIDE $STOP_REASON restarts=$RESTARTS shortStreak=$SHORT_STREAK segSecs=$SEG_SECS exitCode=$EXIT_CODE"
        break
      fi
      log "DECIDE restart-same restarts=$RESTARTS shortStreak=$SHORT_STREAK segSecs=$SEG_SECS node=${CUR_NODE:-none}"
      LAST_NODE="$CUR_NODE"
      if ! wait_profile_free; then
        STOP_REASON="profile-busy-between-segments"
        EXIT_CODE=$(rc_for_stop profile-busy-between-segments)
        log "DRIVER_STOP profile still busy"
        break
      fi
      sleep 5 ;;
    stop:*)
      STOP_REASON="${ACTION#stop:}"
      EXIT_CODE=$(rc_for_stop "$STOP_REASON")
      log "DECIDE $STOP_REASON exitCode=$EXIT_CODE"
      break ;;
  esac
done

log "DRIVER_DONE reason=${STOP_REASON:-unknown} segs=$SEG_INDEX exitCode=$EXIT_CODE"
exit "$EXIT_CODE"
