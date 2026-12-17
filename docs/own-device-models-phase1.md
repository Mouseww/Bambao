# 第一步：设备通道（实现规格）

总设计见 docs/own-device-models.md。这一步只做通道本身：设备列表和在线状态、Center 中转、端到端加密、B 的开放开关、「我的设备」页面、标题栏标识。模型和 Claude Code 走通道是第二、三步。

术语：设备 id = Center 的 `device_sessions.id`（也是 access token 里的 `sid`）。重新登录会得到新的设备 id，旧的那条随退出登录被作废。

## 1. Center（D:/projects/Bambao-Center）

### 数据
- 迁移 0014（手写 SQL，并按 0009-0013 的方式手动加 `_journal.json` 条目）：`device_sessions` 加 `device_name text`（可空）。
- 在线状态和「是否开放」只在内存里，不落库。

### HTTP
- `GET /api/v1/devices`（已有，`apps/api/src/modules/me/routes.ts`）：`DeviceView` 增加 `name`（device_name，没有就 null）、`publicKey`（完整 SPKI base64url）、`online`、`open`、`appVersion`（已有就沿用）。portal 的设备页只多显示名称，别的不改。

### WebSocket `/api/v1/devices/link`
- 依赖：`@fastify/websocket`。`maxPayload` 1 MiB。
- 帧都是 JSON 文本。
- 客户端第一帧 `hello`（10 秒内不到就关闭 4000）：
  `{ t:"hello", token, ts, sig, name, appVersion, open }`
  - token：access token，按 `requireUser` 同样的规则校验（抽出一个不依赖 request 的 `verifyAccess(ctx, token)` 复用）。
  - sig：用设备私钥对 UTF-8 `bambao-link/v1\n${sid}\n${ts}` 的 Ed25519 签名（base64url），用该 session 的 `device_public_key` 验，时差 ±120 秒。没有公钥的会话关闭 4003 `device_key_required`。验不过关闭 4001 `unauthorized`。
  - name（1-64 字符）写入 `device_name`；appVersion 写入 `app_version`。
- 成功回 `{ t:"welcome", self: sid, devices: DeviceView[] }`（本账号未作废的全部设备，含自己）。
- 同一 sid 只保留一条连接：新连接到来时旧连接关闭 4009 `replaced`。
- 在线变化（连上、断开、`open` 变化、改名）时，向同账号其他在线连接推 `{ t:"presence", device: DeviceView }`；设备被作废时推 `{ t:"presence", device: {...同上, revoked: true} }`。
- 客户端改开放状态：`{ t:"state", open }`。
- 中转：客户端发 `{ t:"relay", to, data }`（data 是不透明字符串）。目标必须是同账号的在线设备，服务端转成 `{ t:"relay", from, data }` 发给目标；目标不在线回 `{ t:"undeliverable", to, reason:"offline" }`，不是本账号回 `reason:"unknown"`。Center 不解析 data。
- 心跳：服务端每 25 秒发 `{ t:"ping" }`，客户端回 `{ t:"pong" }`；60 秒没收到任何帧就关闭连接。
- 限流：每账号中转字节数固定窗口，每分钟 64 MiB，超出时这一帧丢弃并回 `{ t:"error", code:"rate_limited" }`。按账号累计中转字节数，只打日志（不记内容）。
- 作废即断开：所有把 `revokedAt` 置位的地方（用户删设备、退出登录、refresh 重放、封号、后台踢下线）调用 hub 的 `kick(sid)`，关闭 4001 `revoked`，并推作废的 presence。
- hub 放在 `ctx` 上，内存 `Map<userId, Map<sid, socket>>`，单实例。

### 部署
Caddy 不用改。宿主机 nginx（不在仓库里）需要给 `/api/` 加 `Upgrade`/`Connection` 头和足够长的 `proxy_read_timeout`（至少 120 秒）。写进 docs/integration.md。

### 测试
用 `@fastify/websocket` 的 `injectWS` 或 `app.listen({port:0})`。覆盖：hello 成功与各种失败、presence 推送、中转成功与 offline/unknown、同 sid 替换、作废断开、限流、心跳超时。在本机跑 `vitest run --no-file-parallelism`。

## 2. 客户端核心（packages/core，D:/projects/Prometheus/Prometheus）

### Center 接入（center.ts、center-device-key.ts）
- `center-device-key.ts` 加通用 `signBytes(key, bytes)` 和 `linkPayload(sid, ts)`（`bambao-link/v1\n${sid}\n${ts}`）。
- `CenterService` 增加：
  - `linkCredentials(): Promise<{ url, token, sid, key } | undefined>`：url 由 baseUrl 换成 ws(s) 加 `/api/v1/devices/link`；未登录或没有可用设备密钥时返回 undefined。
  - 登录状态变化回调 `authChanged`（在 `loginPoll` 成功和 `clearLogin` 里触发），放进 `CenterOptions`。

### 新目录 `packages/core/src/devices/`
- `link-client.ts`：`DeviceLinkClient`，用全局 `WebSocket`，可注入 socket 工厂（同 `agent/remote/link.ts`）。登录后常驻连接，断线指数退避重连（1 秒到 30 秒）；收到 4001/4003 不按退避重连，只在 5 分钟后再试一次（应对时钟偏差等），再被拒就等登录状态变化（welcome 成功后这次机会恢复）；`stop()` 之后登录状态变化不再拉起连接，直到再次 `start()`；60 秒没收到帧就主动断开重连；回 pong。维护设备表（welcome 加 presence），发 `state`、`relay`。
- `e2e.ts`：纯函数，只用 `node:crypto`。
  - 握手：发起方发 `{ k:"hs1", eph, ts, v, sig }`，eph 是一次性 X25519 公钥（raw 32 字节 base64url），v 是本机 Bambao 版本，sig 是设备私钥对 `bambao-e2e/v1\nhs1\n${from}\n${to}\n${eph}\n${ts}` 的签名。应答方用 Center 给的对方公钥验签（时差 ±120 秒），回 `{ k:"hs2", eph, ts, v, sig }`，签名内容 `bambao-e2e/v1\nhs2\n${from}\n${to}\n${ephB}\n${ephA}\n${ts}`（绑定发起方的 eph）。
  - 密钥：X25519 共享秘密经 HKDF-SHA256（salt = ephA 字节 + ephB 字节，info = `bambao-e2e/v1 ${发起方id} ${应答方id}`）得 64 字节，前 32 字节是发起方到应答方的密钥，后 32 字节是反方向。
  - 数据帧 `{ k:"msg", n, ct }`：AES-256-GCM，n 是该方向从 0 递增的序号，IV = 4 个 0 字节 + 8 字节大端 n，AAD = `bambao-e2e/v1 ${n}`，ct = 密文加 16 字节 tag 的 base64url。收到 n 不大于上一个就丢弃（防重放）。
  - 收到对方新的 hs1（验签通过）：没有现成会话就直接建立；已有会话时新会话先挂起，等第一条在新会话下能解开的 msg 到达才替换旧会话（防止重放的 hs1 拆掉活会话）。120 秒内见过的 eph 再次出现的 hs1 直接丢弃。eph 是低阶点（如全 0）时握手失败，不抛异常。
  - 重置帧 `{ k:"rst", ts, sig }`（明文）：收到 msg 但没有会话或解不开时回给对方，sig 是设备私钥对 `bambao-e2e/v1\nrst\n${from}\n${to}\n${ts}` 的签名；同一对端 5 秒内最多回一次。收到方用 Center 给的对方公钥验签（时差 ±120 秒），通过且有会话就丢弃会话，下一次请求重新握手（解决对方重启、会话丢失后请求一直超时）。
  - 对方下线（presence offline）、presence 里对方公钥变了、请求超时，都丢弃会话。中转回 undeliverable 时丢弃会话，但会话建立不到 2 秒的忽略（那条 undeliverable 是建立前发的）。只有自己发起握手或对方 hs1 验签通过后才创建对端记录。
- `peer-rpc.ts`：在 E2E 会话上跑的内层协议，明文 JSON：
  - `{ id, type:"req", method, params }`，`{ id, type:"res", result }` 或 `{ id, type:"res", error:{ code, message } }`，`{ id, type:"event", data }`（给第二、三步的流式用），`{ id, type:"cancel" }`。
  - 明文超过 256 KiB 时分片：`{ id, type:"part", seq, last, chunk, of }`，接收方按 id 拼回再解析。`of` 是内层帧的 type（`req`/`res`/`event`/`cancel`，老版本可能没有）。每个对端同时拼装的 id 最多 8 个、缓冲字符合计最多 32M；超限时 `of` 为 `res` 就让本地对应请求以 `too_large` 失败，`event`/`cancel` 直接丢弃，其他（含缺省）回 `{ id, type:"res", error:{ code:"too_large" } }`。
  - 收到的 req 的 id 还在处理中时回错误 `duplicate_id`，不重复执行。事件回调抛异常只记日志，不影响后续帧。
  - 请求超时默认 30 秒；对方掉线时所有待决请求以 `device_offline` 失败。
  - 方法注册表：本步只有 `ping` → `{ at }`（不受开放开关限制）。其他方法在 B 未开放时回错误 `not_open`。
- `device-hub.ts`：`DeviceHub`，由 `BambaoHost` 持有。登录时启动 link，退出时关闭；管理每个对端的 E2E 会话（按需握手，握手 10 秒超时）和 peer-rpc；记录「正在为哪些设备运行」（入站会话登记表，本步只有接口，第二、三步往里登记；`disconnect(peerId)` 结束该对端的入站会话并丢弃 E2E 会话）；变化时触发 `devicesChanged`。

### 配置
`BambaoConfig.devicesOpen: boolean`，默认 true，仿照 `centerGatewayHidden` 的读写。启动和变化时通过 `state` 帧告诉 Center。

### RPC（packages/protocol）
- `devices.list` → `DevicesState`：
  `{ signedIn: boolean, connected: boolean, self?: string, open: boolean, devices: DeviceInfo[], serving: ServingInfo[] }`
  - `DeviceInfo = { id, name, platform, appVersion, online, open, lastSeenAt, fingerprint, self: boolean }`，fingerprint 是公钥 sha256 前 8 个十六进制字符，大写，分两组（`7F3A 21C9`），和 Center 的 deviceKey 算法一致。
  - `ServingInfo = { deviceId, deviceName, sessions, since, models: string[] }`
- `devices.setOpen { open }` → null
- `devices.ping { id }` → `{ ms }`（走完整的 E2E 握手加一次内层 ping）
- `devices.disconnect { id }` → null
- 推送帧 `{ type:"devices.changed" }`，走 `HostListener` 和 `broadcast`。这些方法只给本人用（共享访客不可调用，参照 `device.sync` 的守卫）。

### 测试
e2e.ts（握手、密钥对称、篡改和重放被拒、签名对象换人被拒）、peer-rpc（请求、错误、超时、分片、取消、掉线）、link-client（用假 socket：hello 签名正确、重连退避、4001 不重连、presence 更新）、device-hub（两个 hub 通过假中转互相 ping 通）。

## 3. 客户端界面（apps/web）

按 docs/mockups/own-device-models.html 第 5、6 张图做，第 1-4、7 张是后面两步。
- 设置左侧导航在「Bambao 账号」下面加「我的设备」（`TAB_GROUPS`），页面 `MyDevicesView`：开放开关、「正在为其他设备运行」（有内容才显示，带「断开」）、本账号设备列表（名称、系统、在线或上次在线、安全码，本机带「本机」标签）、底部说明文字。未登录时显示去登录的提示（复用账号页的登录入口）。
- 标题栏：`SessionTools` 和窗口按钮之间加一个药丸「正在为 X 运行」（多台时「正在为 N 台设备运行」），只在 serving 非空时显示；点开小弹窗列出来源设备、会话数、运行时长、「断开」和「管理我的设备…」（跳到设置的我的设备）。
- 数据：`devices.list`，收到 `devices.changed` 时重新拉取。中英文文案都加。

## 4. 联调（这一步的完成标准，本机部分）
本机起 Center（pglite 或 docker postgres），起两个 Bambao server（不同的数据目录和端口），都登录同一个 Center 账号：两边的「我的设备」互相看到在线；`devices.ping` 来回通；关掉其中一个的开放开关，另一边看到「未开放」；在 Center 删掉其中一台，它的连接被断开；Center 日志里只有字节数。
真机验收（两台物理机器，其中一台开不了 frp）由用户做。
