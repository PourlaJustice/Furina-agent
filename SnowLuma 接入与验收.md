# 芙宁娜 QQ 机器人 · SnowLuma 接入与验收

以下用 `C:\Furina-agent` 和 `C:\SnowLuma` 作为示例安装目录。SnowLuma 的本地运行配置保存在项目下的 `.snowluma-furina`。

## 第一次切换

先将 `qq-bot.example.json` 复制为 `qq-bot.json`，启用机器人，填入测试群白名单、机器人 QQ 号和自行生成的 OneBot Token。编辑 `qq-launcher.json`，将 `botQQ` 设为与 `expectedBotQQ` 一致的账号，再填写 QQ 和 SnowLuma 的实际安装路径。

1. 通过托盘退出旧版芙宁娜。如果之前通过 `npm.cmd run dev` 启动，在该终端按 Ctrl+C。
2. 如果以前启动过 NapCat，退出那个机器人实例，避免同一机器人账号同时登录。日常使用的个人 QQ 可以继续开着。
3. 双击项目根目录的 `一键启动QQ芙宁娜.bat`。启动器会检查 SnowLuma 管理页和 OneBot 鉴权，然后启动芙宁娜。
4. 在浏览器打开 [SnowLuma 管理页](http://127.0.0.1:5199/)。首次使用时，打开项目里的 `.snowluma-furina\gateway.out.log`，搜索 `initial credentials`。用户名为 `admin`。登录并按页面提示改密码、阅读并确认协议。
5. 在桌面 QQ 客户端登录机器人账号 `你配置的机器人 QQ 号`。需要扫码时，用手机确认桌面 QQ 显示的二维码。
6. 回到 SnowLuma 的进程管理页，找到机器人对应的 QQ 进程，点 **加载**。同一台电脑上有多个 QQ 时，核对账号与进程后再加载。启动器默认关闭自动加载。
7. 启动器显示 **SnowLuma OneBot 鉴权通过，机器人 QQ 在线** 后，再等 **Furina Agent 已连接 SnowLuma**。若启动器已超时，完成登录和加载后再双击一键启动。
8. 在白名单群里用 QQ 的成员选择器真正 @ 芙宁娜，发送 `/qq-status`。收到状态后，再发一条普通问题验收模型回复。

## 日常启动

- 双击 `一键启动QQ芙宁娜.bat`。启动器会复用已有服务和已登录的账号。
- QQ 客户端重启后，回 SnowLuma 的进程页加载新的机器人 QQ 进程。
- 芙宁娜控制台的 **QQ 机器人 → SnowLuma 登录管理** 会打开管理页。**重新连接** 会重载芙宁娜的 QQ 接入。

## 排查卡在哪一步

| 状态 | 操作 |
| --- | --- |
| 管理页未响应 | 查看 `.snowluma-furina\gateway.err.log`，检查本机 `5199` 是否被占用。 |
| 管理页可打开，OneBot 未就绪 | 核对机器人 QQ 是否在线，且进程已经加载。OneBot 端口是 `5301`。 |
| SnowLuma 显示加载失败 | 在进程页查看 QQ 版本和加载错误。SnowLuma 和 QQ 需要由同一 Windows 用户启动，权限级别一致。 |
| 鉴权成功，Agent 未就绪 | 从托盘退出旧桌宠，再运行一键启动。查看 `.snowluma-furina\furina.err.log`。 |
| Agent 就绪，群里未回复 | 确认测试群在白名单。先发真正的 `@芙宁娜 /qq-status`，再查 `.snowluma-furina\furina.out.log`。 |

SnowLuma 的管理端口和 OneBot 端口都绑定到 `127.0.0.1`。启动器从 `qq-bot.json` 同步该账号的 OneBot Token。群白名单、角色卡和群聊记忆沿用已有数据。若 QQ 历史接口只返回部分记录，角色卡仍会使用此前在本机存档的记录。

[SnowLuma 官方 Windows 安装说明](https://snowluma.github.io/zh/docs/guide/deploy/windows) · [配置参考](https://snowluma.github.io/zh/docs/guide/configuration)
