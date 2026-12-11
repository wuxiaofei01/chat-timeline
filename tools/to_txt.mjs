// 用法:
//   node tools/to_txt.mjs voices <messages.json> <voices.jsonl>
//       从网页接口 /api/im/web/messages/history 拉下来的原始消息里提取语音列表（给集群转写用）
//   node tools/to_txt.mjs txt <messages.json> <transcripts.jsonl> <out.txt> [我的user_id] [对方昵称]
//       把原始消息 + 转写结果转成 build.mjs / update.mjs 能读的聊天记录 txt
// messages.json 为接口 out_message_list 的合并数组（顺序不限，会按 store_id 去重排序）。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [,, mode, src, aux, out, me = '6a13d91b0000000002001801', other = '萌萌小丸'] = process.argv;
if (!['voices', 'txt'].includes(mode) || !src || !aux) {
  console.error('用法见文件头注释'); process.exit(1);
}

const seen = new Set();
const msgs = JSON.parse(readFileSync(src, 'utf8'))
  .filter(m => !seen.has(m.store_id) && seen.add(m.store_id))
  .sort((a, b) => a.store_id - b.store_id);
const body = m => { try { return JSON.parse(m.content); } catch { return { content_type: -1, content: m.content }; } };
const inner = b => { try { return JSON.parse(b.content); } catch { return {}; } };

if (mode === 'voices') {
  const lines = msgs.filter(m => body(m).content_type === 9 && !m.revoked)
    .map(m => JSON.stringify({ id: m.id, url: inner(body(m)).link }));
  writeFileSync(aux, lines.join('\n') + '\n');
  console.log(`语音 ${lines.length} 条 -> ${aux}`);
  process.exit(0);
}

const asr = new Map();
if (existsSync(aux)) for (const l of readFileSync(aux, 'utf8').split('\n')) {
  if (!l.trim()) continue;
  const r = JSON.parse(l); if (r.text != null) asr.set(r.id, r.text);
}

const flat = s => String(s ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const bj = ts => new Date(ts + 8 * 3600e3); // 北京时间
const unknown = {};
let voices = 0, transcribed = 0;

function render(m) {
  if (m.revoked) return '[系统提示：撤回]';
  const b = body(m), t = b.content_type;
  switch (t) {
    case 1: return flat(b.content);
    case 2: return '[图片]';
    case 4: return '[系统提示：撤回]';
    case 9: {
      const v = inner(b); voices++;
      const sec = Math.max(1, Math.round((v.duration || 0) / 1000));
      const text = asr.get(m.id);
      if (text != null) transcribed++;
      return `[语音 ${sec}秒]${text ? ' ' + flat(text) : ''}`;
    }
    case 13: return inner(b).emojiKey || '[表情]';
    case 16: return '[表情包]';
    case 3: {
      const s = inner(b);
      const title = flat(s.title || s.desc || s.commentContent);
      return '[分享笔记]' + (title ? ' ' + title : '');
    }
    case 0: return '[网页版无法显示的消息]';
    case 10: return flat(b.front_chain) || '[网页版无法显示的消息]'; // 贴背景等系统提示
    case 11: return '[视频]';
    case 17: return '[语音通话]';
    default:
      unknown[t] = (unknown[t] || 0) + 1;
      return flat(b.front_chain) || '[网页版无法显示的消息]';
  }
}

const lines = [];
let day = '', first, last, mine = 0, total = 0;
for (const m of msgs) {
  const d = bj(m.created_at), date = d.toISOString().slice(0, 10), hm = d.toISOString().slice(11, 16);
  if (date !== day) { day = date; lines.push('', `──────── ${date} ${WEEK[d.getUTCDay()]} ────────`); }
  const self = m.sender_id === me;
  lines.push(`[${hm}] ${self ? '我' : other}：${render(m)}`);
  first ??= d; last = d; total++; if (self) mine++;
}
const fmt = d => d.toISOString().slice(0, 16).replace('T', ' ');
const head = [
  `小红书聊天记录 — 与「${other}」`,
  `时间范围：${fmt(first)} ~ ${fmt(last)}`,
  `消息总数：${total} 条（我 ${mine} / ${other} ${total - mine}）`,
  `语音消息：${voices} 条，已转写 ${transcribed} 条`,
  `导出时间：${fmt(bj(Date.now()))}`,
  '说明：语音为集群上 FireRedASR2 方言模型（支持四川话）转写并由 FireRedPunc 自动加标点，仍可能有个别错字；[撤回了一条消息] 为对方/自己撤回的内容（原文不可见）。',
  '============================================================',
];
writeFileSync(out, head.join('\n') + '\n' + lines.join('\n') + '\n');
console.log(head.slice(1, 4).join('\n'));
if (Object.keys(unknown).length) console.warn('未知消息类型:', unknown);
