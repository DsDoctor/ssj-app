# 记账家庭同步服务 v2

Android 1.16 起使用 v2，当前与 1.19 配套。服务只监听指定的家庭 IPv4 地址，只接受同一子网的连接，使用 HTTPS 证书指纹和单手机凭证。只保存 PostgreSQL 的四张现状表，不生成整本快照文件或定时备份。未确认支付、通知日志和图标不进服务器。老版 SQLite 服务见 [v1 说明](legacy-v1.md)，请勿在同一端口同时启动两版。

## 首次部署

Linux 需要 Python 3.11+、libpq、OpenSSL、PostgreSQL 和支持用户服务的 systemd。连接现有个人数据库 `ds_db`。首次新环境使用 [schema.sql](schema.sql)，已有 `ledger` 模式的环境不要重复初始化。若使用早期分类结构，先用旧版 v2 服务接收 Android 1.17 分类调整，确认手机显示已同步，再更新服务代码并执行[分类迁移](migrations/002_drop_historical.sql)。迁移会检查旧分类是否已全部处理。

首次部署可在仓库的 server 目录执行以下命令，按实际情况替换内网地址及凭据文件路径。凭据文件是仅部署用户可读的 JSON，包含 `user` 和 `password`。默认使用本机套接字 `/var/run/postgresql` 和端口 5432。服务所需权限为数据库 CONNECT、模式 USAGE、books 的 SELECT 和同步两列的 UPDATE，以及其余三表的 SELECT、INSERT、UPDATE、DELETE。

```sh
umask 077
dest="$HOME/.local/share/ledger-sync"
mkdir -p "$dest" "$HOME/.config/systemd/user"
cp ledger_server.py delta_store.py delta_server.py requirements.txt "$dest/"
python3 -m pip install --target "$dest/lib" -r requirements.txt
install -m 600 ledger-sync.service "$HOME/.config/systemd/user/"
cd "$dest"
export PYTHONPATH="$PWD/lib" PSYCOPG_IMPL=python
python3 -Bs delta_server.py init 192.168.1.50/24 --credentials "$HOME/.config/postgresql/ds_db.json"
python3 -Bs delta_server.py status
systemctl --user daemon-reload
systemctl --user enable --now ledger-sync.service
```

保持家庭地址固定。默认端口 9443，只在家庭网段允许入站。不要配置公网转发。使用 `loginctl show-user "$USER" -p Linger` 确认用户服务能在无人登录时启动。服务退出后 systemd 每隔 15 秒重试。配置、私钥和凭据摘要在 `~/.config/ledger-sync`，更新程序时保留该目录。

## 配对、换机和撤销

```sh
cd "$HOME/.local/share/ledger-sync"
export PYTHONPATH="$PWD/lib" PSYCOPG_IMPL=python
python3 -Bs delta_server.py status
python3 -Bs delta_server.py code
```

把临时显示的配对码输入自己的「记账 → 设置 → 家庭同步」。前 24 位用于核对服务器证书指纹，后 24 位由服务端一次性校验，10 分钟有效。配对成功后旧手机失去授权。换机前先检查旧手机已同步。在空白新手机配对并确认恢复。两端有互不相干的账本时拒绝覆盖。重新配对只允许相同进度或当前未收到回执的批次。手机丢失时使用 `python3 -Bs delta_server.py revoke` 撤销设备和配对码，账目保留。

## 数据与验证

- `POST /v2/pair` 交换配对码与进度，成功后用设备凭证访问 `/v2/ledger`。配对、写入、恢复和撤销使用同一个文件锁，服务端只留授权摘要。
- `PUT /v2/ledger` 每次提交一本账的变更。服务根据请求原文生成批次标识，事务内核对上次标识、写入行、验证分类关系与退款总额，提交后返回原批次标识和时间。相同批次立即重试不重复写入。409 表示进度冲突，422 表示业务校验拒绝，其他不明结果保留原请求重试。
- `GET /v2/ledger` 在同一只读事务内恢复两个账本及其进度。日常增量上传不读取整本账。只支持手机端写入，直接用数据库工具改记录不会回传到手机。
- 运行 `python3 -B -m unittest discover -s server`。设置 `LEDGER_TEST_DSN` 指向有建库权限的本机临时 PostgreSQL 集群，测试会在新建的随机测试库里执行并清理，不能指向正式服务器。Android 端联调见 [Android 说明](../android/README.md)。
