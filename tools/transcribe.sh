#!/usr/bin/env bash
# 用法: bash tools/transcribe.sh <voices.jsonl> <transcripts.jsonl>
# 把语音列表传到集群，用 meshy-envelope 提交一个纯 CPU 作业到计算节点，
# 在节点上下载音频并用 FireRedASR2 转写，等作业结束后把结果拉回本地（可断点续跑）。
# 登录节点只做文件传输和提交，不跑转写（登录 pod 仅 8 核 / 16 GB）。
# 集群环境（首次需搭好）: $ASR_HOME/env 为 Python venv，$ASR_HOME/FireRedASR2S 含 pretrained_models。
set -euo pipefail
HOST=${ASR_HOST:-xiaofeiwu@login.fpt-k8s.meshy.team}
ASR_HOME=${ASR_HOME:-/data/home/xiaofeiwu/opt/xhs-asr}
CPUS=${ASR_CPUS:-32} WORKERS=${ASR_WORKERS:-4} THREADS=${ASR_THREADS:-8}
src=$1 out=$2
dir=$(cd "$(dirname "$0")" && pwd)

scp -q "$src" "$dir/asr_remote.py" "$HOST:$ASR_HOME/"
if [ -f "$out" ]; then scp -q "$out" "$HOST:$ASR_HOME/transcripts.jsonl"
else ssh "$HOST" "rm -f $ASR_HOME/transcripts.jsonl"; fi

ssh "$HOST" bash -s <<EOF
set -e
cd $ASR_HOME
cat > job.star <<'STAR'
job(
    name = "xhs-asr-wxf",
    resource = Resource(cpus = $CPUS, memory_gb = $((WORKERS * 10 + 16))),
    environment = Environment(no_environment = NoEnvironment()),
    entry = Entry(
        unverified_binary_contact_infra_team_for_support = UnverifiedBinary(
            path = "/usr/bin/bash",
            args = ["-c", "cd $ASR_HOME && env/bin/python asr_remote.py $(basename "$src") transcripts.jsonl --workers $WORKERS --threads $THREADS > asr.log 2>&1"],
        ),
        env = {"HOME": "/data/home/xiaofeiwu"},
    ),
    schedule = Schedule(time_limit = Duration(hours = 6)),
)
STAR
run=\$(meshy-envelope submit job.star 2>&1 | tee /dev/stderr | grep -oE 'fpt-k8s-[0-9]+' | head -1)
echo "作业 \$run 已提交，日志: $ASR_HOME/asr.log"
meshy-envelope wait "\$run"
grep -v ' INFO: ' asr.log | tail -5
EOF
scp -q "$HOST:$ASR_HOME/transcripts.jsonl" "$out"
echo "转写结果 -> $out（$(wc -l < "$out") 条）"
