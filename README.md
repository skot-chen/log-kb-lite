# 日志分析工具 · log-kb-lite

> 把一大堆日志变成看得懂的结论：**什么时候出的问题、最多的是哪类错误、知识库里有没有处理办法**。
> 纯前端，打开网页就能用，日志不会上传到任何服务器。

**在线使用：** [https://skot-chen.github.io/log-kb-lite/](https://skot-chen.github.io/log-kb-lite/) —— 进去点「加载示例日志」→「开始分析」，10 秒看完效果。

**中 / EN**：右上角按钮切换中英文，示例日志、默认规则、知识库和结论都会一起换（English: [open in English](https://skot-chen.github.io/log-kb-lite/?lang=en)）。

## 它能做什么

| 功能 | 说明 |
| --- | --- |
| 自动认时间和级别 | 认得 `2026-09-17 10:02:03`、ISO（带 `Z`/时区）、syslog `Sep 17 10:02:03`、nginx `[17/Sep/2026:10:02:03 +0800]`、Unix 时间戳；级别认 ERROR/WARN/INFO…，也认中文「错误/警告」和 HTTP 状态码 |
| 相似日志归组 | 只差数字、IP、用户 ID、路径的日志归成一组（`user u123 login failed` 和 `user u98 login failed` 是一组），几万行变成十几种要看的问题 |
| 时间线 + 突增提醒 | 按时间切段画堆叠柱状图（错误/警告/其他），自动标出比平时多很多的时段；点柱子直接看那一段的明细 |
| 自动结论 | 例如「10:30–11:00 错误突增：共 68 条…最多的是 vdi-agent 503 超时」「出现最多的错误…知识库建议：重启 vdi-agent」 |
| 关键字分类 | 自定义「关键字 → 分类」，三种匹配方式（包含 / 整词 / 正则），顺序即优先级；规则只看日志内容，不会被前面的 `[ERROR]` 误命中 |
| 知识库建议 | 导入处理经验（每行一条），错误日志自动找最相近的一条（至少 2 个词相同） |
| 一键建分类 | 没被分类的日志组，一键带出建议关键字（优先用只属于这一组的词） |
| 人工验收 | 明细可改分类、勾选验收，按分类/级别/验收状态/关键字/时间段筛选，每页 100 条；重新分析时人工修改会保留 |
| 导出 | 明细 CSV、相似日志 CSV（Excel 直接打开不乱码），也可打印/存 PDF |

性能：5 万行日志在浏览器里分析约 0.3 秒。

## 使用步骤

1. **知识库**（可选）：导入 `.md/.txt/.csv`，每行一条「现象 + 处理办法」，或加载示例 12 条。
2. **分类规则**：默认 5 类（Bug阻塞 / 故障类 / 账号安全 / 性能容量 / 咨询类），可增删改、调顺序。
3. **导入日志**：选文件（可多选）或粘贴，点「开始分析」。Java 堆栈（`at ...`）会自动并到上一行。
4. **分析结果**：看结论和时间线 → 看相似日志 TOP → 在明细里改分类、验收 → 导出。

数据存在浏览器本地（localStorage）。日志超过 2 MB 时不存，刷新后需重新导入。

## 本地运行

```bash
# 直接双击 web/index.html 即可；或者：
python -m http.server 8000   # 然后打开 http://localhost:8000/web/
```

## 开发

```bash
npm test        # 13 个测试：时间/级别识别、归组、突增、知识库匹配、5 万行性能、docs 与 web 是否一致
npm run sync    # 改完 web/ 后同步到 docs/（GitHub Pages 用 docs/）
```

核心逻辑都在 `web/core.js`（纯函数，没有依赖），页面在 `web/index.html`。

### 可选：桌面版 / 后端

- **桌面版**：`cd electron && npm install && npm run pack:win`。推送 `v*` 标签会由 GitHub Actions 自动打包并发到 Releases。
- **Python 后端**（`server/main.py`，FastAPI）：托管页面（`/web/`）并提供一个简单的关键字分类接口 `/api/analyze`、`/api/kb`、`/api/rules`，适合给脚本调用；网页本身不依赖它。
  ```bash
  cd server && pip install -r requirements.txt && uvicorn main:app --port 8000
  # 或 docker compose up
  ```

## 目录

```
log-kb-lite/
├── web/
│   ├── index.html          # 页面
│   └── core.js             # 分析核心：时间/级别、归组、分类、知识库、时间线、结论
├── docs/                   # GitHub Pages（= web/ 的副本，npm run sync 生成）
├── test/core.test.js       # node:test 测试
├── server/                 # 可选 FastAPI 后端 + 示例知识库 kb/sample_corpus.md
├── electron/               # 可选桌面版
└── scripts/sync-docs.js
```

示例日志和知识库都是虚构的。

## 许可

MIT
