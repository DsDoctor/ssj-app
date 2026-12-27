# 记账家庭同步服务

本目录是 v1 全量同步服务，使用 SQLite，不能直接写入 SER9 的 PostgreSQL `ds_db.ledger`。适合一台常开的 Linux 机器和一部负责录入的手机。手机可以离线使用，连回家中网络后上传两本账的完整快照。机器端只保留最新版本和定期备份，不能合并两部手机各自录入的记录。

## 在 Linux 主机上首次运行 v1 服务

使用普通用户，准备 Python 3.11 或更高版本、标准库 sqlite3 和系统 OpenSSL。无需 pip。把本目录中的 `ledger_server.py` 和可选的 `ledger.service` 放到该用户的 `~/ledger-server/`。以下示例假设家庭路由器为这台主机保留了 `192.168.1.50`，请替换为机器实际的固定 IPv4 地址。

```sh
cd ~/ledger-server
python3 --version
python3 -c 'import sqlite3, ssl; print(sqlite3.sqlite_version, ssl.OPENSSL_VERSION)'
openssl version
ip -4 address show
python3 ledger_server.py init 192.168.1.50
python3 ledger_server.py serve
```

- 仅首次需要初始化。默认数据目录为 `~/.local/share/ledger/`，包含证书、私钥、配置和 SQLite 账本。若要变更数据目录，每条命令都需在子命令前加 `--home /实际/目录`，并同步调整服务文件。
- 建议把每日备份放到第二块盘的专用私有目录。首次初始化时可改用 `python3 ledger_server.py init 192.168.1.50 --backups /mnt/second/ledger-backups`。先确认第二块盘已经挂载且当前用户可写。不指定时备份在数据目录下的 `backups/`，同盘备份不能应对硬盘损坏。
- 服务只监听指定的私网 IPv4 的 TCP 9443 端口，只接收来自 10/8、172.16/12 或 192.168/16 地址的请求。请用主机防火墙将来源进一步限制到家庭网段，例如 `192.168.1.0/24`。不要配置公网端口转发、隧道或代理。访客 Wi-Fi 或 AP 隔离可能阻止手机访问。
- HTTPS 使用本机生成的自签证书。无需向手机安装系统根证书。证书有效期 10 年，请保管好 `key.pem`。账本和备份均为明文文件，建议使用加密磁盘和独立的 Linux 用户，勿放入共享目录或提交到仓库。

## 手机配对

保持服务运行，在主机的另一个终端用同一用户执行。

```sh
cd ~/ledger-server
python3 ledger_server.py status
python3 ledger_server.py code
```

让手机连接家庭 Wi-Fi，打开记账应用的同步设置，填入主机的 IPv4 地址和临时显示的 48 位配对码。按界面提示同步或恢复。在机器上再次执行 `status` 核对配对状态和账本版本。版本为 0 表示服务器还没有收到任何快照。`status` 读取本机文件，不能证明服务在线。

配对码 10 分钟内有效，仅用一次。再次生成会废止上一个未使用的码。**不要把配对码发给别人。重新配对成功时，旧手机立即失去授权。** 换机前先让旧手机成功同步，再用空白的新手机配对并恢复。手机丢失时可执行 `python3 ledger_server.py revoke` 立即撤销当前设备及配对码，服务器账本保留。

| 两端状态 | 配对结果 |
| --- | --- |
| 服务器为空 | 授权成功，手机可以上传本地账本。 |
| 服务器已有快照、手机为空 | 授权成功，新手机需恢复服务器记录。 |
| 服务器和手机都有独立记录 | 返回 409，保留原授权和两端账本。先保留两边的副本，再决定使用哪一份。不要为解除冲突直接清空手机。 |

手机尚未成功同步的变更在服务器上无法恢复。已配对的手机遇到普通断网时直接重试同步即可，无需重新生成配对码。

## 开机运行（可选）

若正在前台运行，先按 Ctrl+C 退出。随附的用户级 systemd 配置假设脚本位于 `~/ledger-server/`，且 `/usr/bin/python3` 至少为 3.11。若路径不同，先修改服务文件的 `ExecStart`。选用外置备份盘时需确保启动后挂载正确。

```sh
cd ~/ledger-server
mkdir -p ~/.config/systemd/user
install -m 0644 ledger.service ~/.config/systemd/user/ledger.service
systemctl --user daemon-reload
systemctl --user enable --now ledger.service
systemctl --user status ledger.service
journalctl --user -u ledger.service -n 30
```

无人登录也要运行时，检查 `loginctl show-user "$USER" -p Linger`。如需启用，使用有权限的账户执行 `loginctl enable-linger "$USER"`。这会让该账户的用户级服务在登出后也可继续运行。取消自动启动可执行 `systemctl --user disable --now ledger.service`。

## 备份和恢复

服务每 5 分钟检查一次，每个本地自然日保存第一份可用快照，保留最近 30 份每日文件。当天稍后录入的账目可能尚未进入备份。手动执行 `python3 ledger_server.py backup` 可立即备份当前版本。手动备份和恢复前自动保存的旧版本不参与轮换。每个备份只含版本号和账本快照，不含密钥、授权或配对码。可运行 `status` 核对最近的每日备份，并定期查日志确认没有写盘错误。

**恢复会替换服务器账本并撤销原手机授权。** 先保留手机上的未同步记录，核对备份来源和日期。以下示例适用于 systemd 部署，前台运行时改用 Ctrl+C 停止并在恢复后再次运行 `serve`。

```sh
cd ~/ledger-server
systemctl --user stop ledger.service
python3 ledger_server.py status
python3 ledger_server.py backup
python3 ledger_server.py restore /实际/备份文件.json --confirm
python3 ledger_server.py status
systemctl --user start ledger.service
python3 ledger_server.py code
```

恢复时会先检查快照格式，并在备份目录保存当前已有版本。保存失败时会中止恢复。恢复结果使用一个更高的新版本号。请用空白手机账本配对，取回并核对两本账。不要在未确认备份完整时卸载旧手机应用。若原机器损坏，可在新机器的空目录先运行一次 `init`，然后用独立备份恢复，最后重新配对。

## 协议与本地测试

- 全部请求走 HTTPS，写请求使用 UTF-8 `application/json` 并提供 `Content-Length`。请求上限 20 MiB，账本原文上限 8 MiB。错误响应含中文 `error` 字段。
- 完整配对码的前 24 个小写十六进制字符为证书 DER 的 SHA-256 摘要前缀。手机先校验证书，再向 `POST /v1/pair` 提交后 24 个字符组成的 `code` 和布尔值 `empty`。成功后返回 `token`、当前 `revision`。其余接口要求 `Authorization: Bearer <token>`。
- `PUT /v1/ledger` 接收正整数 `revision` 和快照字符串 `data`。快照顶层需包含 `schema: 1` 和数组 `entries`、`categories`。支持直接切换账本的新版手机省略 `companyEnabled`，旧快照如含该字段则必须为布尔值。服务保留完整原文，不检查每笔业务内容。较高版本可跳号，同版本同原文可重复确认。同版本不同原文或较低版本均返回 409。成功写入事务提交后返回版本号。
- 已运行旧版 v1 服务的设备应先更新服务程序。旧服务会拒收省略 `companyEnabled` 的快照，旧手机也可能无法恢复新版快照。原有账本无需手动改写。
- `GET /v1/ledger` 返回 `revision` 和 `data`。首次写入前分别为 0 和空字符串。
- 在本目录运行 `python3 -B -m unittest -v`。测试使用临时目录、自签证书和本机回环随机端口，不访问家庭服务或真实账本。
