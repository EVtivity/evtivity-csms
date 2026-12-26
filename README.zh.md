<p align="center">
  <img src="assets/evtivity-logo.svg" alt="EVtivity" width="80" height="80" />
</p>

<h1 align="center">EVtivity CSMS</h1>

<p align="center">
  <a href="https://github.com/EVtivity/evtivity-csms/releases/latest"><img src="https://img.shields.io/github/v/release/EVtivity/evtivity-csms?label=Release&color=4ade80" alt="Release" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml"><img src="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FEVtivity%2Fevtivity-csms%2Fbadges%2Fcoverage.json" alt="Coverage" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/blob/main/LICENSE.md"><img src="https://img.shields.io/badge/License-BUSL--1.1-blue.svg" alt="License: BUSL-1.1" /></a>
  <img src="https://img.shields.io/badge/TypeScript-7.x-3178C6.svg" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D26-339933.svg" alt="Node.js" />
  <img src="https://img.shields.io/badge/OCPP-1.6%20%7C%202.0.1%20%7C%202.1-4ade80.svg" alt="OCPP" />
  <img src="https://img.shields.io/badge/OCPI-2.2.1%20%7C%202.3.0-4ade80.svg" alt="OCPI" />
</p>

<p align="center">
  <a href="https://evtivity.com"><img src="https://img.shields.io/badge/Website-evtivity.com-4ade80" alt="Website" /></a>
  <a href="https://discord.gg/kKdJxFRksz"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://www.linkedin.com/company/evtivity"><img src="https://img.shields.io/badge/LinkedIn-EVtivity-0A66C2?logo=linkedin&logoColor=white" alt="LinkedIn" /></a>
  <a href="https://x.com/EVtivity"><img src="https://img.shields.io/badge/X-%40EVtivity-000000?logo=x&logoColor=white" alt="X" /></a>
  <a href="https://www.youtube.com/@evtivity"><img src="https://img.shields.io/badge/YouTube-%40evtivity-FF0000?logo=youtube&logoColor=white" alt="YouTube" /></a>
  <a href="https://www.instagram.com/evtivity"><img src="https://img.shields.io/badge/Instagram-evtivity-E4405F?logo=instagram&logoColor=white" alt="Instagram" /></a>
  <a href="https://www.reddit.com/r/EVtivity"><img src="https://img.shields.io/badge/Reddit-r%2FEVtivity-FF4500?logo=reddit&logoColor=white" alt="Reddit" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <strong>简体中文</strong> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

EVtivity 是一个 AI 驱动的电动汽车充电平台。其核心是一套兼容 OCPP 1.6、2.0.1 和 2.1 的充电桩管理系统（CSMS），用于电动汽车充电基础设施。系统支持与充电桩的实时 WebSocket 通信、OCPI 2.2.1/2.3.0 漫游、ISO 15118 即插即充，并提供运营商 REST API 以及面向运营商和驾驶员的两个 React 前端。

AI 内置于运营商控制台中。AI 助手回答关于充电桩、会话、营收和运营的问题，读取充电桩屏幕照片、PDF 或日志等附件，并提出只有在运营商确认后才会执行的更改。客服辅助以驾驶员的语言起草工单回复。两者均支持 Anthropic、OpenAI、Gemini 或 DeepSeek，密钥和个人数据在发送给模型前会被脱敏。

## 架构

```mermaid
graph TB
    subgraph Frontends
        CSMS[CSMS]
        Portal[Driver and Guest Charging Portal]
    end

    subgraph Backend Services
        API[REST API]
        OCPP[OCPP Server]
        OCPI[OCPI Server]
        Worker[Worker]
    end

    subgraph Data
        DB[(PostgreSQL)]
        Redis[(Redis)]
    end

    subgraph External
        Stations[Charging Stations]
        Partners[OCPI Partners]
    end

    CSMS -->|REST| API
    Portal -->|REST| API
    API <-->|pub/sub| Redis
    OCPP <-->|pub/sub| Redis
    OCPI <-->|pub/sub| Redis
    Worker --> DB
    Worker --> Redis
    API --> DB
    OCPP --> DB
    OCPI --> DB
    Stations -->|OCPP 1.6/2.0.1/2.1| OCPP
    Partners <-->|OCPI 2.2.1/2.3.0| OCPI
```

## 功能概览

### AI 驱动的运营

| 功能           | 描述                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------- |
| AI 助手        | 用自然语言询问充电桩、会话、营收和运营情况。回答以流式输出，对话会被保存，支持搜索、重命名和删除   |
| 图片和文件分析 | 可附加图片（如充电桩屏幕照片）以及 PDF、CSV、文本、日志和 JSON 文件                                |
| 确认后更改     | 助手通过 API 工具读取数据。它提出的更改会显示确认卡片，只有在运营商确认后才会执行                  |
| 自动洞察       | 针对您选择的充电站和充电桩，给出充电桩、会话和授权问题的根因说明                                   |
| 客服辅助       | 以驾驶员的语言起草工单回复，以运营商的语言起草内部备注，并列出参考的来源                           |
| 服务商选择     | Anthropic、OpenAI、Google Gemini 或 DeepSeek，可按功能或按用户设置，并可调整推理强度               |
| 脱敏与防护     | 密钥和个人数据在发送给模型前会从工具结果中脱敏。设置、密钥、用户、支付和充电桩安全不在其访问范围内 |
| 五种语言       | 以运营商的语言回答：英语、德语、西班牙语、简体中文和繁体中文                                       |
| 限额与审计     | 按用户和按充电站的速率限制、每个用户的每日 token 预算，以及通过助手所做更改的审计记录              |

### OCPP 合规

| 功能         | 描述                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------- |
| 协议支持     | OCPP 1.6、2.0.1 与 2.1 同时多版本运行                                                           |
| 安全配置文件 | SP0 至 SP3，含 mTLS 客户端证书认证                                                              |
| 远程控制     | 启动/停止会话、复位、解锁连接器、设置充电曲线                                                   |
| 本地授权     | 由运营商管理推送同步的桩级授权列表                                                              |
| 预约         | EVSE 级预约，自动到期监控并通知车主                                                             |
| 充电桩消息   | 八种状态模板（可用、占用、预约、充电中、暂停、放电、故障、不可用），通过 SetDisplayMessage 推送 |
| 即插即充     | ISO 15118 PKI，支持 Hubject OPCP 与手动证书提供者                                               |

### 充电桩管理

| 功能         | 描述                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 多充电站层级 | 充电站、充电桩、EVSE 与连接器，按运营商进行充电站访问控制                                                              |
| 实时监控     | 通过 server-sent events 实时呈现连接器状态、会话活动与电表读数                                                         |
| 充电桩图片   | 按桩上传、打标签并使用车主可见标志发布                                                                                 |
| 固件管理     | 全网固件升级活动，可按桩调度并跟踪状态                                                                                 |
| 配置         | 配置模板，含桩级配置漂移检测和批量下发                                                                                 |
| 充电桩指标   | NEVI 在线率合规、ChargeX KPI、利用率与故障率报告                                                                       |
| 高峰时段     | 按充电桩呈现的日/小时会话频率热图                                                                                      |
| 远程诊断     | 触发状态通知、获取诊断、清除故障                                                                                       |
| 充电站维护   | 安排一次性或立即生效的维护窗口：使桩离线、取消重叠预约，可选地优雅停止活动会话并通知车主，并在充电站列表中显示维护标识 |
| 充电站布局   | 每个充电站（停车场、办公或零售、路边、车场或自定义）的 3D 和 2D 展示，带实时充电桩状态，并可回放最近 90 天中的任意一天 |
| 蜂窝连接     | 来自 Hologram 或 1NCE 的 SIM 状态、数据会话和 SIM 告警，调制解调器信号等级，每次断连的可能原因，以及蜂窝网络重置       |
| SIM 卡库存   | 每张 SIM 一条记录，支持 CSV 导入和导出、关联到充电桩以及关联历史                                                       |
| 数据方案     | 按充电桩或充电站设置的 Wi-Fi 或有线以及蜂窝 OCPP 设置组，带 WebSocket 压缩，以降低蜂窝数据用量                         |

### 智能充电

| 功能         | 描述                                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 负载管理     | 充电站级功率预算，支持平均分配与基于优先级的分配                                                                                         |
| 充电曲线     | OCPP 充电曲线下发，支持复合调度                                                                                                          |
| 按路线充电   | 按发车时间和所需电量为车场充电站的每辆车队车辆规划充电，不超过配电盘、回路和相位限制，优先使用最便宜的时段，并提供车队就绪视图和风险通知 |
| 巴士车场接口 | 面向巴士车场管理系统和 ITCS 的 VDV 463 1.1.0 WebSocket 接口：接收充电请求，发送实时充电信息和预测荷电状态                                |
| 空闲检测     | 多信号空闲检测（chargingState、功率计、状态）含宽限期                                                                                    |
| V2G          | 基于 OCPP 2.1 chargingState 的 V2G 放电状态跟踪                                                                                          |

### 计费与支付

| 功能           | 描述                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------- |
| 费率引擎       | 平价、时段、星期、季节、节日与能量阈值费率                                                      |
| 费率分配       | 按车主、车队、充电桩、充电站分配费率组，并按优先级解析                                          |
| 分段计费       | 会话中费率变化时按段跟踪成本                                                                    |
| 空闲与预约费用 | 含宽限期的按分钟空闲费、按分钟预约费                                                            |
| 多币种         | 10 种货币，使用 Intl.NumberFormat 格式化                                                        |
| 支付处理       | Stripe 和 Adyen 预授权、扣款、部分与全额退款                                                    |
| 访客充电       | 通过二维码为未登录车主提供卡支付                                                                |
| 支付终端       | 充电桩上的读卡器，通过终端服务商云端控制。支持模拟和 ID TECH 服务商。ID TECH 尚不能用于生产环境 |
| 开票           | 会话票据、月度对账单与营收对账                                                                  |
| 发票付款信息   | EUR 发票上的银行信息、付款参考号和 EPC 二维码                                                   |

### 漫游

| 功能               | 描述                                                                       |
| ------------------ | -------------------------------------------------------------------------- |
| OCPI 2.2.1 / 2.3.0 | 同时支持 CPO 与 eMSP 角色及双版本                                          |
| 合作伙伴管理       | 凭据交换、端点注册与连接状态监控                                           |
| 充电站发布         | 按充电站发布控制，并按合作伙伴设置可见性                                   |
| 合作伙伴角色审批   | 新的 OCPI 合作伙伴在运营商批准角色之前没有任何角色                         |
| CDR 生成           | 自动生成充电明细记录并推送给 eMSP 合作伙伴                                 |
| 令牌授权           | 外部车主令牌的实时与离线授权                                               |
| 远程命令           | CPO 命令接收（START_SESSION、STOP_SESSION、RESERVE_NOW、UNLOCK_CONNECTOR） |
| 漫游充电桩搜索     | 在车主门户浏览与搜索合作伙伴网络的充电桩                                   |

### 车主体验

| 功能       | 描述                                             |
| ---------- | ------------------------------------------------ |
| 车主门户   | 移动优先的网页门户，含二维码扫描、会话管理与历史 |
| 附近桩搜索 | 基于位置的搜索，含地图视图与实时可用性           |
| 访客充电   | 无需账号，在桩侧使用 Stripe 完成支付             |
| 活动仪表盘 | 月度充电摘要，含按车辆估算的能量、费用与里程     |
| 月度对账单 | 按自然月提供的会话明细对账单                     |
| 收藏       | 保存常用桩并快速访问                             |
| 车队管理   | 车队分组与车队级费率，可分配车主令牌             |
| 车辆管理   | 基于真实效率的车辆档案，用于能量到里程估算       |
| RFID 自助  | 车主在门户中自行添加与管理 RFID 卡               |
| 头像       | 驾驶员和运营人员可生成头像或上传照片             |
| 应用内通知 | 实时通知铃铛，含历史抽屉与按渠道偏好             |
| 工单       | 含会话关联、退款操作与 S3 附件的工单             |
| 通知       | 会话、支付、预约与工单的邮件与短信通知           |

### 可持续性

| 功能         | 描述                                                          |
| ------------ | ------------------------------------------------------------- |
| 碳跟踪       | 基于 EPA eGRID 与 Ember 区域电网强度计算每次会话的 CO2 减排量 |
| 充电站碳区域 | 在 60 个预置区域因子中为每个充电站分配碳强度区域              |
| 仪表盘集成   | 运营商仪表盘上的 CO2 减排统计卡，含日环比                     |
| 会话展示     | 在运营商与车主端的会话表与详情中展示 CO2 列                   |
| 可持续性报告 | 月度趋势图、按充电站细分、等效树木与 CSV 导出                 |
| 门户集成     | 在票据、月对账单与活动页展示碳影响                            |

### 安全与访问

| 功能           | 描述                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------- |
| 身份认证       | 基于 JWT 的运营商与车主认证及基于角色的访问控制                                           |
| SAML SSO       | 可配置 IdP 的 SAML 2.0 单点登录，含自动配给与属性映射                                     |
| API 密钥       | 长期 API 密钥，继承创建者的充电站访问权限                                                 |
| 多因子认证     | TOTP 验证器应用、邮箱码与短信码选项，恢复码，以及对所有运营人员、所选角色或驾驶员强制 MFA |
| 通行密钥       | 通行密钥和 FIDO2 安全密钥可作为第二因素，并可选择无密码登录                               |
| 密码策略       | 运营人员和驾驶员共用一套密码策略，会话时长分别设置                                        |
| 安全通知       | 登录因素、手机号或邮箱变更，或创建 API 密钥时发送邮件或短信通知                           |
| 充电站访问控制 | 按运营商分配充电站，默认拒绝                                                              |
| 邮箱验证       | 车主自助注册时在门户访问前完成账户验证                                                    |
| 防爬虫         | 运营商与车主登录使用 Google reCAPTCHA v3                                                  |
| 审计日志       | 运营操作日志，便于合规与安全审查                                                          |

### 报告与分析

| 功能         | 描述                                       |
| ------------ | ------------------------------------------ |
| 仪表盘       | 营收、能量、会话数与连接器状态的实时图表   |
| 可定制仪表盘 | 每位用户可排列和隐藏实时仪表盘图表         |
| 报告         | 9 种报告，含能耗、营收、利用率与故障       |
| NEVI 合规    | 按 NEVI 要求跟踪桩在线率并管理排除停机时间 |
| 计划发送     | 通过邮件或 FTP 按可配置计划自动发送报告    |

### 通知与消息

| 功能         | 描述                                                                  |
| ------------ | --------------------------------------------------------------------- |
| 事件驱动告警 | 41 种可配置的 OCPP 事件类型，可按事件配置接收人、通道与模板           |
| 车主通知     | 按车主提供会话、支付、预约与工单通知                                  |
| 通道         | 邮件（SMTP）、短信（Twilio）、Webhook 与应用内                        |
| 签名 Webhook | 外发 Webhook 带有用生成的签名密钥创建的 `X-EVtivity-Signature` 请求头 |
| 模板编辑器   | WYSIWYG 邮件编辑器，支持拖拽变量与实时预览                            |
| 邮件版式     | 适用于所有外发邮件的可配置 HTML 包装模板                              |
| 通知历史     | 发送日志，含邮件预览与短信/推送内联展开                               |

### 部署与运维

| 功能           | 描述                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 部署选项       | Docker Compose、Kubernetes Helm Chart（Istio/Envoy Gateway）与 AWS CDK（ECS）                                            |
| 水平扩展       | 无状态服务，跨 Pod 使用基于 Redis 的 OCPP 连接注册                                                                       |
| 自动扩缩       | API 与 OCPP 的 Kubernetes HPA，缩容稳定化感知 WebSocket                                                                  |
| 限流           | 可配置全局与按端点限流，并对认证设独立限制                                                                               |
| 可观测性       | Prometheus 指标、Grafana 仪表盘、Loki 日志聚合                                                                           |
| 文件存储       | Amazon S3 或 MinIO、Wasabi 等 S3 兼容服务商                                                                              |
| 数据保留       | 在仪表盘中设置日志、计量值、审计历史和 AI 数据的保留期                                                                   |
| 系统信息       | 每个进程的版本和设置，支持搜索和按部分筛选                                                                               |
| 一致性测试     | 面向 CSMS SUT（OCPP 2.1、2.0.1 和 1.6）与充电桩 SUT（OCPP 2.1 和 1.6）的内置 OCTT 测试运行器，提供仪表盘报告与按模块结果 |
| 多语言 UI      | 5 种语言：英语、德语、西班牙语、简体与繁体中文                                                                           |
| 响应式筛选     | 所有列表页的筛选控件在平板与移动端折叠为下拉                                                                             |
| 服务器宕机页面 | CSMS 与门户在 API 不可达时显示带重试的友好错误页                                                                         |
| 发布管理       | stable、alpha 与 beta 渠道。每个 stable 版本将 Helm Chart 与 AWS CDK 应用提升到其版本                                    |

## 部署

| 方式                  | 适用场景                                         | 源码                                                                          | 指南                                                                          |
| --------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Docker Compose        | 本地开发与单主机安装                             | 本仓库中的 `docker-compose.yml`                                               | [Docker Compose](https://www.evtivity.com/zh/docs/deployment/docker-compose/) |
| Kubernetes Helm Chart | Kubernetes 生产环境（Istio 或 Envoy Gateway）    | [EVtivity/evtivity-csms-helm](https://github.com/EVtivity/evtivity-csms-helm) | [Helm Chart](https://www.evtivity.com/zh/docs/deployment/helm-chart/)         |
| AWS CDK               | AWS 生产环境（ECS Fargate、Aurora、ElastiCache） | [EVtivity/evtivity-csms-cdk](https://github.com/EVtivity/evtivity-csms-cdk)   | [AWS](https://www.evtivity.com/zh/docs/deployment/aws/)                       |

Helm Chart 与 AWS CDK 应用只跟随 stable 版本。每个 stable 版本会将两者提升到其版本。

### 服务端点

使用 Helm Chart 时，每个服务通过 Gateway API 公开在各自子域名上：

| 服务               | URL                                | 公网端口 | 内部端口 |
| ------------------ | ---------------------------------- | -------- | -------- |
| CSMS 仪表盘        | https://csms.your-domain.com       | 443      | 80       |
| 车主门户           | https://portal.your-domain.com     | 443      | 80       |
| REST API           | https://api.your-domain.com        | 443      | 3001     |
| OCPP WebSocket     | wss://ocpp.your-domain.com         | 443      | 8080     |
| OCPP WebSocket TLS | wss://\<load-balancer-ip\>         | 8443     | 8443     |
| OCPI 服务          | https://ocpi.your-domain.com       | 443      | 3002     |
| Grafana            | https://grafana.your-domain.com    | 443      | 3000     |
| Prometheus         | https://prometheus.your-domain.com | 443      | 9090     |
| API 文档           | https://api.your-domain.com/docs   | 443      | 3001     |

所有主机名共享同一个负载均衡 IP。请将各主机名的 DNS 记录指向该 IP。OCPP TLS（端口 8443）作为独立的 `LoadBalancer` 服务以供使用 Security Profile 3（mTLS）的桩直连。

## Skills

[EVtivity Agent Skills](https://github.com/EVtivity/evtivity-skills) 让你的 AI 编程助手学会使用 EVtivity。它们遵循开放标准 [Agent Skills](https://agentskills.io)，因此同一套技能可用于 Claude Code、Codex、GitHub Copilot、Gemini CLI、Cursor 等助手。

| 技能                        | 用途                                                   |
| --------------------------- | ------------------------------------------------------ |
| `evtivity-getting-started`  | 用 Docker 在本地安装并运行 EVtivity，然后登录          |
| `evtivity-deployment`       | 用 Docker Compose、Helm 或 AWS CDK 部署和升级          |
| `evtivity-configuration`    | 配置环境变量、密钥、认证、数据库和充电桩安全           |
| `evtivity-csms`             | 使用运营后台：充电站、充电桩、会话、驾驶员、用户、报表 |
| `evtivity-billing`          | 设置价格、接入 Stripe 或 Adyen、退款、开票和车队账单   |
| `evtivity-energy`           | 限制和分配站点功率、充电配置文件和车队发车计划         |
| `evtivity-local-controller` | 运行站点网关，断网时充电桩仍可充电                     |
| `evtivity-portal`           | 使用驾驶员门户：查找充电桩、充电、支付、管理卡片       |
| `evtivity-mobile-app`       | 构建、定制品牌并发布驾驶员移动应用                     |
| `evtivity-integrations`     | 接入 Webhook、AI 智能体（MCP 服务器）和 SIM 服务商     |
| `evtivity-api`              | 调用 REST API：API 密钥、错误码、OCPP 命令接口         |
| `evtivity-simulator`        | 运行模拟的 OCPP 1.6、2.0.1 和 2.1 充电桩及充电会话     |
| `evtivity-conformance`      | 发送 OCPP 命令、查看消息日志并运行 OCTT 一致性测试     |
| `evtivity-troubleshoot`     | 定位并修复故障服务、充电桩连接或登录问题               |
| `evtivity-report-issue`     | 收集版本和已脱敏的日志，起草 GitHub issue              |

为任意助手安装：

```bash
npx skills add EVtivity/evtivity-skills
```

技能版本使用与 EVtivity 相同的标签。请安装与你的部署版本一致的标签。欢迎为新技能提交 pull request 和发起讨论。

## 许可证

Copyright (c) 2025-2027 EVtivity. 保留所有权利。

您可以为自身运营下载并运行本软件。您不得复制、再分发、逆向工程，或将本软件作为托管或 SaaS 产品提供。您不得出售本软件或向他人收取访问费用。

完整条款见 [LICENSE.md](LICENSE.md)。许可咨询请联系 evtivity@gmail.com。
