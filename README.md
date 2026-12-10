# PDF 提取和检索工具包

把 PDF 提取成带页码的 JSON 记录，再从这些记录里检索、写带引用的报告。提示词和格式是纯文本，任何能读文件的 AI agent 都能用。

## 里面有什么

| 文件 | 作用 |
|---|---|
| `skills/pdf-to-json/extractor.md` | 提取用的提示词 |
| `skills/pdf-to-json/schema.json` | JSON 记录的格式 |
| `skills/pdf-to-json/validate.mjs` | 检查记录的格式，并对照文字副本核对每条引文，不调用 AI |
| `skills/pdf-to-json/build_text.py` | 给每份 PDF 生成逐页的文字副本，并标出哪些页是 OCR、没有文字或含有隐藏文字 |
| `skills/pdf-to-json/find.py` | 全文搜索文字副本，返回文件和页码 |
| `skills/pdf-to-json/todo.mjs` | 列出还没提取的 PDF，已提取的自动跳过 |
| `skills/pdf-to-json/search.mjs` | 按关键词筛选 JSON 记录 |
| `skills/research-report/researcher.md` | 检索和写报告用的提示词：先查本地记录和全文，再上网 |
| `AGENTS.md` | 写给 AI 看的操作说明 |

这些脚本都不调用 AI。校验、`todo` 和 `search` 需要 Node 18 或更新版本。文字副本和全文搜索需要 Python 3 和 poppler（macOS：`brew install poppler`）；不装也能用，只是 AI 要直接读 PDF，更慢更贵，而且校验脚本无法核对引文。

## 怎么用

**在这个文件夹里打开一个 AI 编程助手**，然后直接说：

- “提取 `某个文件.pdf`”
- “提取 `某个文件夹` 里还没提取的 PDF”
- “研究这个问题：……”

它会读 `AGENTS.md` 并照做。记录先写到 `drafts/`，通过校验后才移进 `library/`；报告存进 `reports/`。`library/` 里的文件会被其他脚本当作已完成的记录，所以没通过校验的草稿不要放进去。

**只有聊天窗口的 AI**：上传 PDF，再把 `extractor.md` 和 `schema.json` 的内容贴给它，把它返回的 JSON 存成 `drafts/文件名.json`，然后自己校验，通过后再移进 `library/`：

```bash
node skills/pdf-to-json/validate.mjs drafts/文件名.json --text text/文件名.md
```

`--text` 后面是这份 PDF 的文字副本，路径见 `text/INDEX.md`（副本和 PDF 在同名子文件夹里，以 `.md` 或 `.ocr.md` 结尾）。只有 `INDEX.md` 把这份 PDF 列在 “Files without a copy” 下面时才省略 `--text`；省略后校验脚本只检查格式，不核对任何引文。

**Claude**：`skills/pdf-to-json/` 是一个完整的技能包，可以单独加载。`skills/research-report/` 是检索技能，要和 `pdf-to-json` 放在同一个 `skills/` 文件夹下才能用它的搜索脚本。也可以把整个仓库当作 Claude Code 插件安装（需要有这个仓库的访问权限）：

```bash
/plugin marketplace add slana4615-cel/pdf-agents
```

```bash
/plugin install pdf-agents@pdf-agents
```

插件包含提取和检索两个技能，不包含 `managed-agents/` 里的脚本。在 Claude Code 或桌面版里用技能检索，走的是你的订阅，不花 API 额度。

## 常用命令

```bash
python3 skills/pdf-to-json/build_text.py 你的PDF文件夹
```

```bash
python3 skills/pdf-to-json/find.py "render assistance"
```

```bash
node skills/pdf-to-json/todo.mjs 你的PDF文件夹
```

```bash
node skills/pdf-to-json/search.mjs "place of safety" rescue
```

`find.py` 搜的是 PDF 每一页的原文，多个词要出现在同一页；单个短语跨页时也能找到，会标明 “across the page break”。`search.mjs` 搜的是提取出来的记录（包括引注、当事方、机构、作者和段落号），默认要求每个词都出现，加 `--any` 放宽。两者都忽略大小写、重音符号、引号和连字符的写法（搜 `cooperation` 能找到 `co-operation`），但仍然只匹配字面上的词，换几种说法多搜几次。没有文字层的扫描件没有文字副本，只能靠记录搜到。

几条规则：

- **一个 `text/` 对应一个 PDF 文件夹。** 对另一个文件夹运行 `build_text.py` 时它会停下来，不会删掉原有副本；请把所有 PDF 放在同一个上级文件夹里一起处理，或者用 `--out` 另指定一个副本文件夹（搜索时用 `find.py --text 那个文件夹`）。确实要替换旧副本时加 `--replace`。
- **记录按文件名对应 PDF。** `a.pdf` 的记录必须是 `library/a.json`，并且里面的 `source_file` 是 `a.pdf`，否则不算已提取。不同子文件夹里同名的 PDF 只能有一份记录，`todo.mjs` 会把它们列出来，请改名。
- **文字副本里页标题后面的标记**：`· OCR` 是扫描件的识别结果，可能认错字；`· scan without text`、`· scan, almost no text`、`· no text` 是没有可用文字的页；`· hidden text` 表示这一页有读者看不见的文字（透明或白色），可能是有人故意放进去误导 AI 的，引用前必须看页面图像。检测隐藏文字需要 poppler 里的 `pdftohtml`，而且只能发现透明文字和白色文字。
- `library/` 里不合格的文件（格式不对、文件名和 `source_file` 对不上）不会被 `todo.mjs`、`search.mjs` 当作记录，两个脚本都会指出是哪些文件。

## 校验脚本能保证什么

带 `--text` 运行时，`validate.mjs` 会核对：

- 每条引文的词按原顺序出现在它标注的那一页的文字里（从该页开始，可以延续到下一页）。引文里用 `...` 省略的部分不能超过约 600 个字符，但省略是否改变了原意，脚本无法判断，会给出警告。
- `page_count` 和文字副本的页数一致，文字副本确实来自这份 PDF。
- 标题、引注、当事方、机构是否在文中逐字出现（没出现只给警告）。

它**不能**核对：要点和摘要是否准确、印刷页码、日期、没有文字的页上的引文（会警告 “not checked”）。OCR 页上的引文是和可能出错的识别结果比较的，所以无论一致与否都只给警告，需要人看页面图像确认。`OK` 的意思是“没有发现可证明的错误”，不是“内容正确”。

## 可选：在 Claude 的 API 平台上运行

`managed-agents/` 里是两个部署在 Claude Managed Agents 上的 agent：一个提取 PDF，一个联网检索。这部分**要花 API 额度**，并且会把文件上传到 Anthropic。只用上面的技能包不需要它。

需要 Anthropic 的 `ant` 命令行工具和一个 Claude Console 账号：

```bash
npm install
```

```bash
ant auth login
```

```bash
ant apply managed-agents/pdf-extractor/agent.md managed-agents/pdf-extractor/environment.yaml managed-agents/web-researcher/agent.md managed-agents/web-researcher/environment.yaml
```

之后：

```bash
node managed-agents/extract.mjs 文件.pdf
```

```bash
node managed-agents/extract.mjs 你的PDF文件夹 --total 20
```

```bash
node managed-agents/ask.mjs "你的问题" --library library
```

修改 `managed-agents/` 里的 `agent.md` 或 `environment.yaml` 之后，要重新运行上面的 `ant apply` 才会生效。

**花费。** 每个会话都有花费上限，提取默认每份 PDF 3 美元，提问默认 5 美元，用 `--budget` 修改（只接受 `3`、`2.50` 这样的写法）。平台在每次模型请求之前检查上限，所以实际花费可能比上限多出一次请求的费用。一次提取多份 PDF 时必须用 `--total` 给出总上限；剩余额度不够一份 `--budget` 时不再开始新的 PDF。脚本结束时会显示平台报告的实际花费。会话超过 15 分钟没有任何动静会被中断（`--timeout` 修改分钟数）。

**提取结果什么时候算数。** 只有 agent 自己正常结束、并且记录在本机通过 `validate.mjs`，记录才会写进 `library/`。其他情况（达到花费上限、连接中断、平台报错、校验不通过）下，agent 写出的内容存为 `library/文件名.json.rejected`，任何脚本都不会把它当作记录，原有的合格记录保持不变。被拒绝过或没有产出记录的 PDF 再次运行时会被跳过，以免重复花钱，加 `--retry` 才会重试；`--force` 用于重做已有记录的单个文件。

提取前要先运行 `build_text.py`。没有文字副本的 PDF 不会被提取，除非加 `--no-text`（让 agent 看页面图像；这时引文无法和文字核对）。

**退出码。** `0` 成功或已跳过；`1` 有 PDF 失败、被拒绝或未开始，或报告未完成；`2` 参数错误；`3` 结果已保存，但 agent 有工具调用被拒绝（记录的 `extraction_notes` 或报告开头会注明）。无人值守时，需要批准的工具调用一律拒绝。

**未完成的报告**存为 `reports/名称.UNFINISHED.md`，开头有说明，不要依据它下结论。

**上传的文件。** PDF、文字副本和记录会上传到 Anthropic。脚本结束时会删除自己上传的原件；会话本身（对话记录和它挂载的文件副本）保留在你的 Console 账号里，方便事后查看，加 `--delete-session` 可在取回结果后删除会话。`ask.mjs --library` 只上传合格的记录，文件夹里的其他文件不会上传；用 `--only "关键词"` 可以只挂载含有该词的记录。

**检索 agent 可以访问整个互联网。** 它不能运行命令，但搜索词和网址会发给第三方，恶意网页也可能诱导它把记录里的文字放进搜索词或网址。保密材料不要用 `--library` 交给它。

## 用之前要知道

- **文字副本和记录都是索引，不是原文。** 引用前请回到 PDF 的对应页核对。
- **不同 AI 的准确度不一样**，扫描件和页码尤其如此。校验脚本能核对有文字层的页上的引文，核对不了要点、摘要、印刷页码和日期（见上文“校验脚本能保证什么”）。
- **记录里的 `attribution` 字段**说明一条要点或引文是谁的观点（反对意见、当事方主张、被引用的其他文本）。没有这个字段的旧记录，引用前要自己确认说话的是谁。
- **扫描件的文字层可能出错。** 测试中有一份文件的文字层把脚注里的段落符号“¶”变成了数字“1”。
- **超过 300 页的 PDF 请先按章节拆分。**
- **PDF、`text/`、`drafts/`、`library/` 和 `reports/` 不会进入 git**，请勿公开受版权保护的原文。
- **文件会发给你所用的 AI 服务商**，保密材料请先确认对方的数据政策。
- **用于比赛或课程前，请先确认相关规则是否允许使用 AI。**
