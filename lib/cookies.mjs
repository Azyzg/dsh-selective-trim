// cookies：DSH 桌面客户端 Cookie 库的堆积清理
// 关键限制：DSH 运行期间 Chromium 独占 Cookie 库，连只读打开都会失败，
// 所以「清」只能在 DSH 完全退出后做；插件这边负责看状态、生成一键脚本。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { 数据根 } from './base.mjs'

export const 上次结果文件 = path.join(数据根, 'cookie-last.json')
export const 清理脚本 = path.join(数据根, '清cookies.cmd')
const 插件根 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const 内脚本 = path.join(插件根, 'tools', 'purge-cookies.mjs')

export function 桌面Cookie库() {
  const 漫游 = process.env.APPDATA || ''
  if (!漫游) return ''
  return path.join(漫游, '@deepseek-ai', 'dsh-desktop', 'Network', 'Cookies')
}

// Cookies.bak-* 是每次清理留下的整库备份：不清会越攒越多
export function cookie备份们() {
  const 库 = 桌面Cookie库()
  if (!库) return []
  const 目录 = path.dirname(库)
  let 名 = []
  try {
    名 = fs.readdirSync(目录)
  } catch {
    return []
  }
  const 列 = []
  for (const n of 名) {
    if (!n.startsWith('Cookies.bak-')) continue
    const p = path.join(目录, n)
    try {
      const st = fs.statSync(p)
      列.push({ 名: n, 路径: p, 字节: st.size, 时间: st.mtimeMs })
    } catch {
      /* 读不到就跳过 */
    }
  }
  列.sort((a, b) => b.时间 - a.时间)
  return 列
}

export function 读上次() {
  try {
    return JSON.parse(fs.readFileSync(上次结果文件, 'utf8'))
  } catch {
    return null
  }
}

export async function cookie状态() {
  const 库 = 桌面Cookie库()
  const 备份 = cookie备份们()
  const 有库 = !!库 && fs.existsSync(库)
  let 库大小 = 0
  let 最后写入 = 0
  if (有库) {
    try {
      const st = fs.statSync(库)
      库大小 = st.size
      最后写入 = st.mtimeMs
    } catch {
      /* 读不到就留 0 */
    }
  }
  // 能只读打开才算「现在就能清」；运行中的 DSH 会锁住它
  let 当前可读 = false
  if (有库) {
    try {
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(库, { readOnly: true })
      try {
        db.prepare('select count(*) c from cookies').get()
        当前可读 = true
      } finally {
        db.close()
      }
    } catch {
      当前可读 = false
    }
  }
  return {
    ok: true,
    库,
    库存在: 有库,
    库大小KB: Math.round((库大小 / 1024) * 10) / 10,
    最后写入,
    当前可读,
    备份数: 备份.length,
    备份总MB: Math.round((备份.reduce((a, x) => a + x.字节, 0) / 1048576) * 10) / 10,
    最新备份: 备份[0]?.名 || '',
    上次: 读上次(),
    脚本: fs.existsSync(清理脚本) ? 清理脚本 : '',
  }
}

// 生成一个双击就用的 .cmd：内容保持 ASCII，避免 GBK 解码把中文命令拆坏
// 已经存在就不重写（内容固定，重写只会刷新修改时间，没有意义）
// 找一个真的 node.exe。宿主进程的 process.execPath 是 DeepSeek Harness.exe（Electron），
// 直接写进去双击会再启动一个 DSH，而不是跑脚本。
function 找节点() {
  const 家 = process.env.USERPROFILE || ''
  const 候选 = [
    process.env.DSH_NODE || '',
    ...(家 ? 扫运行时(家) : []),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
  ]
  for (const p of 候选) {
    try {
      if (p && /node\.exe$/i.test(p) && fs.existsSync(p)) return p
    } catch {}
  }
  return 'node'
}

function 扫运行时(家) {
  const 根 = path.join(家, '.dsh', 'dsh-runtimes')
  try {
    return fs.readdirSync(根)
      .map((名) => path.join(根, 名, 'dependencies', 'node', 'bin', 'node.exe'))
      .filter((p) => fs.existsSync(p))
  } catch {
    return []
  }
}

export function 生成清理脚本() {
  if (!fs.existsSync(内脚本)) throw new Error(`插件里缺 ${内脚本}`)
  const 节点 = 找节点()
  const 体 = [
    '@echo off',
    'setlocal',
    `"${节点}" "${内脚本}" --clean --keep=3 %*`,
    'echo.',
    'pause',
    '',
  ].join('\r\n')
  // 内容没变就不重写，避免每次点都刷新修改时间
  if (fs.existsSync(清理脚本) && fs.readFileSync(清理脚本, 'utf8') === 体) return { 路径: 清理脚本, 已存在: true }
  fs.mkdirSync(数据根, { recursive: true })
  fs.writeFileSync(清理脚本, 体, 'utf8')
  return { 路径: 清理脚本, 已存在: false }
}

// 在资源管理器里选中这个文件（宿主进程调 explorer，不经过浏览器）
export function 打开脚本位置(文件) {
  if (!fs.existsSync(文件)) return false
  try {
    const 子 = spawn('explorer.exe', [`/select,${文件}`], { detached: true, stdio: 'ignore' })
    子.unref()
    return true
  } catch {
    return false
  }
}
