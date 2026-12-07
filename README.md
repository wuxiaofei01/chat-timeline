# 聊天时光机

静态网页，内容以 AES-256-GCM 加密存放在 `data.enc` 中，密钥由密码经 PBKDF2（SHA-256，60 万次）派生。
输入正确密码后在浏览器本地解密并按日期浏览；密码错误时解密失败，看不到任何内容。
仓库中不含任何明文聊天记录。

## 重新生成数据

```bash
node tools/build.mjs <聊天记录.txt> <密码> data.enc
```

## 增量更新

```bash
node tools/update.mjs <新增聊天记录.txt>
```

用密码解密现有 `data.enc`，与新导出的记录合并后重新加密写回。密码在终端里隐藏输入（或通过环境变量 `CHAT_PASSWORD` 传入）。
新记录中第一个完整的一天及之后的日期以新记录为准，更早的日期保留原数据。

## 从网页导出 + 集群转写语音

1. 在已登录小红书的浏览器里，从 `https://edith.xiaohongshu.com/api/im/web/messages/history?chat_user_id=<对方id>&last_id=<游标>&start_id=0&limit=30` 往前翻页，把每页的 `out_message_list` 合并成一个 JSON 数组 `messages.json`。
2. 提取语音列表并在集群计算节点上转写（FireRedASR2-AED + FireRedPunc，经 meshy-envelope 提交纯 CPU 作业，登录节点只负责传文件和提交）：

```bash
node tools/to_txt.mjs voices messages.json voices.jsonl
bash tools/transcribe.sh voices.jsonl transcripts.jsonl
```

3. 生成聊天记录 txt 并增量合并：

```bash
node tools/to_txt.mjs txt messages.json transcripts.jsonl new.txt
node tools/update.mjs new.txt
```
