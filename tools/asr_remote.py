# 在集群计算节点上运行（由 tools/transcribe.sh 通过 meshy-envelope 提交，不要在登录节点跑）：下载语音 -> 16k wav -> FireRedASR2-AED + FireRedPunc 转写。
# 用法: python asr_remote.py <voices.jsonl> <out.jsonl> [--workers 4] [--threads 8]
#   voices.jsonl 每行 {"id": ..., "url": ...}
#   out.jsonl    每行 {"id": ..., "text": ...}；已有结果会跳过（可断点续跑）
# 依赖 FireRedASR2S 仓库与 pretrained_models、imageio-ffmpeg（见 tools/transcribe.sh 里的 ASR_HOME）。
import argparse, json, os, subprocess, sys, tempfile, urllib.request
from multiprocessing import Process, Queue

ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('out')
# workers × threads 不要超过作业申请的 CPU 数，否则线程抖动会慢近百倍；每个 worker 加载模型约 6 GB 内存。
ap.add_argument('--workers', type=int, default=4)
ap.add_argument('--threads', type=int, default=8)
ap.add_argument('--home', default=os.path.expanduser('~/opt/xhs-asr/FireRedASR2S'))
args = ap.parse_args()

try:  # 计算节点没有系统 ffmpeg，用 venv 里 imageio-ffmpeg 自带的静态版
    import imageio_ffmpeg; FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
except ImportError:
    FFMPEG = 'ffmpeg'


def worker(wid, jobs, results):
    try:
        run_worker(wid, jobs, results)
    except BaseException as e:
        print(f'worker {wid} 异常退出: {e!r}', flush=True)
        raise
    finally:
        results.put(None)  # 无论如何通知主进程，避免卡死


def run_worker(wid, jobs, results):
    for k in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS'): os.environ[k] = str(args.threads)
    import torch
    torch.set_num_threads(args.threads)
    os.chdir(args.home); sys.path.insert(0, args.home)
    from fireredasr2s import FireRedAsr2System, FireRedAsr2SystemConfig
    gpu = torch.cuda.is_available()
    cfg = FireRedAsr2SystemConfig(enable_lid=False)
    for sub in (cfg.vad_config, cfg.asr_config, cfg.punc_config):
        if hasattr(sub, 'use_gpu'): sub.use_gpu = gpu
    asr = FireRedAsr2System(cfg)
    tmp = tempfile.mkdtemp(prefix=f'xhsasr{wid}_')
    while (job := jobs.get()) is not None:
        raw, wav = os.path.join(tmp, 'a.m4a'), os.path.join(tmp, 'a.wav')
        try:
            urllib.request.urlretrieve(job['url'], raw)
            subprocess.run([FFMPEG, '-y', '-loglevel', 'error', '-i', raw, '-ar', '16000', '-ac', '1',
                            '-acodec', 'pcm_s16le', '-f', 'wav', wav], check=True)
            text = asr.process(wav, uttid=str(job['id']))['text'].strip()
            results.put({'id': job['id'], 'text': text})
        except Exception as e:
            results.put({'id': job['id'], 'error': repr(e)[:300]})


if __name__ == '__main__':
    todo = [json.loads(l) for l in open(args.src) if l.strip()]
    done = set()
    if os.path.exists(args.out):
        done = {json.loads(l)['id'] for l in open(args.out) if l.strip() and 'text' in json.loads(l)}
    todo = [j for j in todo if j['id'] not in done]
    print(f'待转写 {len(todo)} 条（已完成 {len(done)}）', flush=True)
    if not todo: sys.exit(0)
    jobs, results = Queue(), Queue()
    for j in todo: jobs.put(j)
    n = min(args.workers, len(todo))
    for _ in range(n): jobs.put(None)
    procs = [Process(target=worker, args=(i, jobs, results)) for i in range(n)]
    for p in procs: p.start()
    finished = ok = err = 0
    with open(args.out, 'a') as f:
        while finished < n:
            r = results.get()
            if r is None: finished += 1; continue
            if 'text' in r:
                f.write(json.dumps(r, ensure_ascii=False) + '\n'); f.flush(); ok += 1
            else:
                err += 1; print('失败', r, flush=True)
            if (ok + err) % 50 == 0: print(f'进度 {ok + err}/{len(todo)}', flush=True)
    for p in procs: p.join()
    print(f'完成: 成功 {ok}，失败 {err}', flush=True)
