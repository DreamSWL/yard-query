# 三场站箱号查询（盐港 / 鸿港 / 港航）

一个输入框，同时查三套堆场系统数据库，结果并排对比。

## 功能

- **按箱号**：11 位精确查询 / 只输数字按「箱号后段」匹配 / 字母开头按「箱主代码前缀」匹配
- **按船公司**：输入船公司代码（如 `COSS`、`OOLU`）列出该船公司在场全部箱
- **含已出场**开关：关掉只看在场，打开包含已出场（显示出场日期）
- 三场站并发查询 + 30 秒结果缓存 + 每场站独立超时与错误隔离

## 部署

见 `DEPLOY-CLOUD.md`。Render 一键部署读 `render.yaml`，数据库连接信息全部走环境变量，仓库里不含任何地址与口令。

## 环境变量

| 变量 | 说明 |
|---|---|
| `PORT` / `HOST` | 监听端口与地址（云端一般 `10000` / `0.0.0.0`） |
| `DB_SERVER` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` | SQL Server 连接信息 |
| `AUTH_USER` / `AUTH_PASSWORD` | 网页登录口令 |
| `AUTH_SECRET` | cookie 签名密钥，换了等于全员登出 |
| `AUTH_DISABLED` | `true` 关闭登录（仅内网调试） |
| `TIMEOUT_MS` | 单库查询超时 |

本地开发：复制 `config.example.json` 为 `config.json`，把连接信息填进去即可（`config.json` 已在 `.gitignore` 与 `.dockerignore` 里）。

## 结构

```
server.js             HTTP 服务、鉴权接入、三场站并发聚合、缓存
auth.js               口令登录（HMAC cookie）
adapters/sqlserver.js 数据库查询与字段归一化
adapters/outsystems.js 原有网页接口（应急备用）
public/               前端（单页，无构建步骤）
```

## 数据说明

- 在场判定：`dt_OUT_Date IS NULL OR dt_OUT_Date < '1901-01-01'`
- 库里时间存 UTC，展示时 +8 小时
- 堆位字段（`vch_OF_Zone/LineA/Row/Tier`）三套系统基本没录入，页面显示「未维护」
- 单次查询上限 200 条/场站，超出标「已截断」
