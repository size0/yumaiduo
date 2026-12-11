#!/bin/bash
# 统一的部署入口：部署前比对基线，防止覆盖别人的改动。
# 用法:
#   agent-deploy.sh snapshot                     重新生成基线快照
#   agent-deploy.sh check <目标文件> <新文件>     只比对，不部署
#   agent-deploy.sh deploy <目标文件> <新文件>...  比对通过后部署并更新基线
set -eu
RT=/home/ubuntu/customer-agent-runtime/r20261110-01/runtime
BU=/home/ubuntu/customer-agent-runtime/r20261110-01/business
CSR=/home/ubuntu/agent-console/r20261110-01
BASE=/home/ubuntu/deploy-baseline
LOG=/home/ubuntu/deploy-baseline/deploy.log
mkdir -p "$BASE"

paths_for(){ # 收集受管文件
  find "$RT" -maxdepth 1 -name '*.mjs' -o -maxdepth 1 -name '*.py' 2>/dev/null
  find "$BU" -maxdepth 1 -name '*.mjs' 2>/dev/null
  find "$BU/python/application" -maxdepth 1 -name '*.py' 2>/dev/null
  echo "$CSR/console-server.mjs"
  find "$CSR/public/web" -maxdepth 1 -name '*.js' 2>/dev/null
}

snapshot(){
  : > "$BASE/MANIFEST.md5"
  while IFS= read -r f; do [ -f "$f" ] && md5sum "$f" >> "$BASE/MANIFEST.md5"; done < <(paths_for | sort -u)
  cp "$BASE/MANIFEST.md5" "$BASE/MANIFEST.snapshot.md5"
  echo "  基线已生成：$(wc -l < "$BASE/MANIFEST.md5") 个文件"
}

check_one(){ # $1=目标 $2=新文件
  local target="$1" new="$2"
  local base_md5 cur_md5
  base_md5=$(grep -F "  $target" "$BASE/MANIFEST.snapshot.md5" 2>/dev/null | awk '{print $1}' | head -1)
  cur_md5=$(md5sum "$target" 2>/dev/null | awk '{print $1}')
  if [ -z "$base_md5" ]; then echo "  [新增] $target（基线里没有）"; return 0; fi
  if [ "$base_md5" != "$cur_md5" ]; then
    echo "  [冲突] $target 与基线不一致："
    echo "         基线 $base_md5"
    echo "         当前 $cur_md5"
    echo "         → 别人改过这个文件，先看差异再决定，--force 可强制覆盖"
    return 3
  fi
  echo "  [一致] $target"
  return 0
}

case "${1:-}" in
  snapshot) snapshot ;;
  check) shift; while [ $# -ge 2 ]; do check_one "$1" "$2" || true; shift 2; done ;;
  deploy)
    shift; force=0
    [ "${1:-}" = "--force" ] && { force=1; shift; }
    ok=1
    args=()
    while [ $# -ge 2 ]; do
      if ! check_one "$1" "$2"; then [ $force -eq 0 ] && ok=0; fi
      args+=("$1" "$2"); shift 2
    done
    if [ $ok -eq 0 ]; then echo "  部署已中止（先处理冲突，或用 --force）"; exit 3; fi
    for ((i=0;i<${#args[@]};i+=2)); do
      t="${args[i]}"; n="${args[i+1]}"
      sudo cp -f "$n" "$t"; sudo chown ubuntu:ubuntu "$t" 2>/dev/null || true
      echo "  已部署 $t"
    done
    snapshot
    echo "$(date '+%F %T') 部署 $((${#args[@]}/2)) 个文件" >> "$LOG"
    ;;
  *) echo "用法: agent-deploy.sh snapshot|check|deploy [--force] <目标> <新文件>..."; exit 1 ;;
esac
