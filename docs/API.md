# 公共 API v1

通过当前 Vault 的 `app.plugins.plugins['cloud-reference']?.api` 获取；消费者先检查 `version === 1`。`cloud-reference:ready` 和 `cloud-reference:unloaded` 是 workspace 事件，消费者须卸载监听和打开器。不将其他插件内部 `store` 视为公共接口。

完整类型：[types/api.d.ts](../types/api.d.ts)。

| 方法 | 行为 |
|---|---|
| `listAccounts()` | 仅返回账号身份和名称，不返回凭据 |
| `pickResource({folder?,signal?})` | 打开快速引用窗口，取消返回 null |
| `browse(folder,{offset?,signal?})` | 重新解析目录身份，返回一页列表 |
| `search(folder,query,{offset?,signal?})` | 服务端当前目录与子目录关键词搜索，不超过 30 个字符 |
| `resolve(ref,{fresh?,signal?})` | 普通读取可复用内存中已核验的元数据，包括目录与搜索结果。缓存时长由用户设置。fresh 跳过已完成缓存，合并同身份的在途读取 |
| `open(ref,{opener?,signal?})` | 显式打开器优先，其次为文件扩展名规则，最后使用对应资源类型的默认设置 |
| `toMarkdown(ref,label?)` | 普通 Markdown，保留原名称/路径快照 |
| `parseReference(uri)` | 严格解析版本、账号、文件/目录身份，无网络 |
| `registerOpener({id,label?,canOpen,open})` | 返回注销函数。`web` 和 `baidu-client` 为保留名称 |
| `toMediaCoreHandoff(target,refs)` | 构造待确认候选，不写入 MediaCore |
| `diagnostics()` | 无网络的计数快照，不包含身份、路径和凭据 |

`offset` 以条目数表示：0、50、100。一次只取一页；`nextOffset === null` 表示没有下一页。过滤结果不代表网盘完整召回。禁止自动翻完所有页面建立索引。

资源字段 `provider + accountId + fileId + kind` 是身份；`name/path` 是快照。数字 ID 必须使用原始十进制字符串，不能经过 JavaScript Number。版本 1 支持百度，根目录用本协议专用 `fileId='0'`，不能作为 MediaCore 文件候选。

`baidu-client` 通过 macOS 百度网盘客户端打开目录和受支持的文件预览，其他文件定位所在目录。客户端使用自己的登录态，调用方应提醒用户登录引用所属的百度账号。`web` 显式选择网页定位。文件与目录可分别配置默认行为。“跟随平台”在 macOS 使用客户端，其他桌面平台以网页定位文件，以 Obsidian 浏览目录。从 macOS 同步来的默认客户端偏好在其他平台按当地默认行为执行；显式请求不支持的客户端仍会报错。

打开器的 `canOpen` 与 `open` 只会收到冻结且无凭据的引用；`canOpen` 必须同步返回布尔值，异步结果会被拒绝并观察其错误，`open` 另收到取消信号。默认打开器按刚解析的最新扩展名选择，不额外重复查询元数据。它负责判断是否真正支持远程打开，不得未经确认下载整个文件；移除打开器后，在途解析不能继续调用旧打开器。不根据标题推断漫笺书库、Work 或版本。

## MediaCore 边界

参照其 `media-resource-handoff/v1`，Work/Series 关系、主要入口和用户确认仍由 MediaCore 维护。[适配器示例](../examples/mediacore-adapter.cjs) 同时返回稳定 ref、Markdown 和候选。

通过 `const intake = app.plugins.plugins['media-core']?.resourceIntake` 取得 Media Core 的导入接口。调用前检查对应方法是否存在。

- 用 `await intake.pickCloudResource(target, {signal})` 选择文件或目录。目标 `target` 包含 `type`（`work` 或 `series`）和 `uid`。返回的 `status` 为 `previewed` 时，待确认预览已打开，关联仍需用户保存。`cancelled` 表示已取消。
- 已有结构化引用时，用 `await intake.openPreview(api.toMediaCoreHandoff(target, refs))` 打开候选预览。
- 已有 Cloud Reference URI 或完整 Markdown 引用时，支持粘贴引用的构建可用 `await intake.openPreview(text, {file})` 打开预览。`file` 是目标作品或系列的库内文件。

交接候选保留百度网页备用地址、账号 ID、文件 ID、文件或目录类型及路径快照。两个 ID 均为十进制字符串。Media Core 可据此还原引用并调用 `api.open(ref)` 沿用打开偏好，也可在 macOS 上显式指定 `{opener: 'baidu-client'}`。普通 Markdown 中的稳定链接仍由 Cloud Reference 处理。

网盘插件不认识 Work，不直接编辑任何作品文件。MediaCore 卸载时普通 Markdown 引用仍可用；网盘插件卸载时消费者应显示暂不可用并保留已有身份。
