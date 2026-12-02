// 清理 DSH 桌面客户端堆积的 dsh-auth-* cookie（插件内置版）
// 前提：DSH 必须完全退出，Chromium 独占 cookie 库，运行中一定失败。
//   node purge-cookies.mjs                 只看状态
//   node purge-cookies.mjs --clean         真删（先备份，旧备份只留最近 --keep 份）
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const 参 = process.argv.slice(2)
const clean = 参.includes('--clean')
const keepArg = 参.find((x) => x.startsWith('--keep='))
const keep = Math.max(1, Number(keepArg ? keepArg.split('=')[1] : 3) || 3)

const 漫游 = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
const 库 = path.join(漫游, '@deepseek-ai', 'dsh-desktop', 'Network', 'Cookies')
const 目录 = path.dirname(库)
const 上次 = path.join(os.homedir(), '.dsh', 'selective-trim', 'cookie-last.json')

const 出 = (o) => console.log(JSON.stringify(o, null, 2))
const 死 = (msg, 细节 = '') => {
  出({ ok: false, 错误: msg, ...(细节 ? { 细节 } : {}) })
  记下({ ok: false, 错误: msg, 时间: new Date().toISOString() })
  process.exit(1)
}
function 记下(o) {
  try {
    fs.mkdirSync(path.dirname(上次), { recursive: true })
    fs.writeFileSync(上次, JSON.stringify(o, null, 2), 'utf8')
  } catch {
    /* 写不了就算了 */
  }
}

if (!fs.existsSync(库)) 死(`cookie 库不存在：${库}`)

// 独占探测：拿不到写事务说明 DSH 还开着
let db
try {
  const { DatabaseSync } = await import('node:sqlite')
  db = new DatabaseSync(库)
  db.exec('BEGIN IMMEDIATE')
  db.exec('ROLLBACK')
} catch (e) {
  死('库被占用，清不了 —— 先把 DSH 完全退出（含托盘）再跑', e.message)
}

const 计 = (sql) => {
  try {
    return db.prepare(sql).get()
  } catch {
    return null
  }
}

const 总 = 计('select count(*) c from cookies')
const 鉴权 = 计("select count(*) c, sum(length(name)) len from cookies where name like 'dsh-auth-%'")
const 前 = {
  ok: true,
  库,
  大小KB: Math.round((fs.statSync(库).size / 1024) * 10) / 10,
  总条目: 总?.c ?? '?',
  dsh_auth条目: 鉴权?.c ?? '?',
}

if (!clean) {
  db.close()
  出({ ...前, 模式: 'dry-run（什么都没删）', 下一步: '加 --clean 再跑一次真删' })
  process.exit(0)
}

const 戳 = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const 备份 = `${库}.bak-${戳}`
try {
  fs.copyFileSync(库, 备份)
} catch (e) {
  死('备份失败，什么都没删', e.message)
}

let 删 = 0
try {
  const r = db.prepare("delete from cookies where name like 'dsh-auth-%'").run()
  删 = Number(r.changes ?? 0)
  for (const sql of ['PRAGMA wal_checkpoint(TRUNCATE)', 'VACUUM']) {
    try {
      db.exec(sql)
    } catch {
      /* 尽力而为 */
    }
  }
} catch (e) {
  try {
    db.close()
  } catch {}
  死(`删除失败（备份在 ${备份}）`, e.message)
}
const 剩 = 计('select count(*) c from cookies')
try {
  db.close()
} catch {}

// 只留最近 keep 份整库备份，别让 Cookies.bak-* 越攒越多
let 清备份 = 0
try {
  const 们 = fs
    .readdirSync(目录)
    .filter((n) => n.startsWith('Cookies.bak-'))
    .map((n) => ({ n, t: fs.statSync(path.join(目录, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
  for (const { n } of 们.slice(keep)) {
    try {
      fs.unlinkSync(path.join(目录, n))
      清备份 += 1
    } catch {
      /* 删不掉就留着 */
    }
  }
} catch {
  /* 目录读不到就算了 */
}

const 结果 = { ...前, 模式: 'clean', 删除条目: 删, 剩余条目: 剩?.c ?? '?', 备份, 清掉旧备份: 清备份, 时间: new Date().toISOString() }
记下(结果)
出({ ...结果, 提示: 'cookie 下次启动自动重签，不影响登录；备份确认无误后可删' })
