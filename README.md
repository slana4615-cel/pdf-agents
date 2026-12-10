# PDF 提取和检索工具包

把 PDF 提取成带页码的 JSON 记录，再从这些记录里检索、写带引用的报告。提示词和格式是纯文本，任何能读文件的 AI agent 都能用。

## 里面有什么

| 文件 | 作用 |
|---|---|
| `skills/pdf-to-json/extractor.md` | 提取用的提示词 |
| `skills/pdf-to-json/schema.json` | JSON 记录的格式 |
| `skills/pdf-to-json/validate.mjs` | 检查记录是否合格，不调用 AI |
| `skills/pdf-to-json/build_text.py` | 给每份 PDF 生成逐页的文字副本，并标出哪些页是 OCR |
| `skills/pdf-to-json/find.py` | 全文搜索文字副本，返回文件和页码 |
| `skills/pdf-to-json/todo.mjs` | 列出还没提取的 PDF，已提取的自动跳过 |
| `skills/pdf-to-json/search.mjs` | 按关键词筛选 JSON 记录 |
| `prompts/researcher.md` | 检索和写报告用的提示词 |
| `AGENTS.md` | 写给 AI 看的操作说明 |

这些脚本都不调用 AI。校验、`todo` 和 `search` 需要 Node 18 或更新版本。文字副本和全文搜索需要 Python 3 和 poppler（macOS：`brew install poppler`）；不装也能用，只是 AI 要直接读 PDF，更慢更贵。

## 怎么用

**在这个文件夹里打开一个 AI 编程助手**，然后直接说：

- “提取 `某个文件.pdf`”
- “提取 `某个文件夹` 里还没提取的 PDF”
- “研究这个问题：……”

它会读 `AGENTS.md` 并照做。记录存进 `library/`，报告存进 `reports/`。

**只有聊天窗口的 AI**：上传 PDF，再把 `extractor.md` 和 `schema.json` 的内容贴给它，把它返回的 JSON 存成文件，然后自己校验：

```bash
node skills/pdf-to-json/validate.mjs library/文件名.json
```

**Claude**：`skills/pdf-to-json/` 是一个完整的技能包，可以单独加载。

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

`find.py` 搜的是 PDF 每一页的原文，多个词要出现在同一页。`search.mjs` 搜的是提取出来的记录，默认要求每个词都出现，加 `--any` 放宽。两者都只匹配字面上的词，换几种说法多搜几次。没有文字层的扫描件没有文字副本，只能靠记录搜到。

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
node managed-agents/ask.mjs "你的问题" --library library
```

每次运行都有花费上限，提取默认 3 美元，提问默认 5 美元，用 `--budget` 修改。检索 agent 可以访问整个互联网，保密材料不要交给它。

## 用之前要知道

- **文字副本和记录都是索引，不是原文。** 引用前请回到 PDF 的对应页核对。
- **不同 AI 的准确度不一样**，扫描件和页码尤其如此。校验脚本只能保证格式。
- **扫描件的文字层可能出错。** 测试中有一份文件的文字层把脚注里的段落符号“¶”变成了数字“1”。
- **超过 300 页的 PDF 请先按章节拆分。**
- **PDF、`library/` 和 `reports/` 不会进入 git**，请勿公开受版权保护的原文。
- **文件会发给你所用的 AI 服务商**，保密材料请先确认对方的数据政策。
- **用于比赛或课程前，请先确认相关规则是否允许使用 AI。**
