// 会话体检：查「会话在面板里不见 / 显示未命名 / 打不开」的四类原因，并按需修。
//   ① 帧结构：首帧必须能独立解出**一行** header，否则宿主列表直接跳过这个会话
//   ② 位置：header 里的 cwd 必须和所在的 --编码目录-- 一致
//   ③ 标题缓存：投影缓存里的 identity(cwd/createdAt/isSeeded) 要和 header 一致，否则标题被丢
//   ④ 登记表：workspace.json 的 sessionIds 要和磁盘对得上，时间戳必须是 ISO 字符串（数字会让宿主崩）
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { 家, 会话根, 投影根, 备份根, zstd魔, 每帧行数, 记 } from './base.mjs'
import { 读全文, 写会话, 校验 } from './io.mjs'
import { 解码根, 从文件读标题, 读标题 } from './sessions.mjs'

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
const 登记表 = path.join(家, '.dsh', 'storages', 'workspace.json')
const 备份目录 = path.join(备份根, 'doctor')

function 编根(p) {
  const s = String(p).replace(/[\\:]/g, '-').replace(/[^A-Za-z0-9._-]/g, (ch) => '~' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0'))
  return '--' + s.replace(/-+/g, '-') + '--'
}

function 时间戳() {
  return new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
}

// 帧边界：返回每帧的 [起, 止)，最后一帧止于文件尾
function 帧们(buf) {
  const 起们 = []
  let 位 = 0
  for (;;) {
    const i = buf.indexOf(zstd魔, 位)
    if (i < 0) break
    起们.push(i)
    位 = i + 4
  }
  return 起们.map((起, k) => [起, k + 1 < 起们.length ? 起们[k + 1] : buf.length])
}

function 读首帧(文件) {
  const buf = fs.readFileSync(文件)
  const 帧 = 帧们(buf)
  if (!帧.length) return { 错: '文件里找不到 zstd 帧头' }
  let 文
  try {
    文 = zlib.zstdDecompressSync(buf.subarray(帧[0][0], 帧[0][1])).toString('utf8')
  } catch (e) {
    return { 错: '首帧解不开：' + String(e?.message || e) }
  }
  const 换 = 文.indexOf('\n')
  if (换 < 0) return { 错: '首帧里没有换行，不是一个完整的 header 帧' }
  let 头
  try {
    头 = JSON.parse(文.slice(0, 换))
  } catch (e) {
    return { 错: '首帧第一行不是合法 JSON：' + String(e?.message || e) }
  }
  return { 头, 头文: 文.slice(0, 换), 多带: 文.length - 换 - 1, 帧数: 帧.length, 字节: buf.length }
}

export function 扫会话() {
  const 表 = []
  const 走 = (目录, 组名) => {
    for (const n of fs.readdirSync(目录, { withFileTypes: true })) {
      const p = path.join(目录, n.name)
      if (n.isDirectory()) {
        const f = path.join(p, 'session.v4.jsonl.zstd')
        if (fs.existsSync(f)) 表.push({ id: n.name, 文件: f, 组: 组名 || path.basename(p) })
        else 走(p, 组名 || path.basename(p))
      }
    }
  }
  if (fs.existsSync(会话根)) 走(会话根, '')
  return 表
}

export function 体检() {
  const 报告 = []
  const 问题 = []
  const 提示 = []
  const 记行 = (级, 文) => {
    报告.push((级 === '坏' ? '[问题] ' : 级 === '注意' ? '[注意] ' : '[OK]   ') + 文)
    if (级 === '坏') 问题.push(文)
    else if (级 === '注意') 提示.push(文)
  }
  const 会话们 = 扫会话()
  const 头表 = new Map()
  for (const s of 会话们) {
    const 读 = 读首帧(s.文件)
    if (读.错) { 记行('坏', s.id + ' 首帧读不出来：' + 读.错); continue }
    头表.set(s.id, 读.头)
    s.头 = 读.头
    s.帧数 = 读.帧数
    if (读.多带 !== 0) 记行('坏', s.id + ' 首帧里不止一行 header（多带了 ' + 读.多带 + ' 字节），列表会跳过它')
    const 该在 = 编根(读.头.cwd)
    const 实际 = s.组
    if (该在 !== 实际) 记行('坏', s.id + ' 放在 ' + 实际 + '，但 header 的 cwd 是 ' + 读.头.cwd + '（应该在 ' + 该在 + '）')
    if (读.帧数 === 1 && 读.字节 > 64 * 1024) 记行('注意', s.id + ' 整份只有 1 帧（' + 读.字节 + ' 字节），像被整份重压过')
  }
  // 标题缓存
  const 缓存们 = fs.existsSync(投影根) ? fs.readdirSync(投影根).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : []
  for (const s of 会话们) {
    if (!s.头) continue
    const 档 = path.join(投影根, s.id + '.json')
    if (!fs.existsSync(档)) { 记行('注意', s.id + ' 没有标题缓存（列表会先显示「未命名」，点开一次自动补上）'); continue }
    let 记录
    try { 记录 = JSON.parse(fs.readFileSync(档, 'utf8')) } catch (e) { 记行('注意', s.id + ' 标题缓存读不出来：' + String(e?.message || e)); continue }
    const 身份 = 记录?.record?.identity
    if (!身份) { 记行('注意', s.id + ' 标题缓存里没有 identity'); continue }
    const 差 = ['cwd', 'createdAt', 'isSeeded'].filter((k) => 身份[k] !== s.头[k])
    if (差.length) 记行('坏', s.id + ' 标题缓存的 identity 和日志不一致（' + 差.join(',') + '），标题会被丢掉')
    const 标题 = 记录?.record?.rows?.title?.val
    if (标题 === undefined || 标题 === null) 记行('注意', s.id + ' 缓存里没有标题（会话可能是空的）')
  }
  const 野缓存 = 缓存们.filter((c) => !会话们.some((s) => s.id === c))
  if (野缓存.length) 记行('注意', '缓存里有 ' + 野缓存.length + ' 条已经不存在的会话（只占地方，不影响使用）')
  // 登记表
  let 工作区数 = 0
  let 已登记 = 0
  if (!fs.existsSync(登记表)) 记行('坏', '找不到 ' + 登记表)
  else {
    let 店
    try { 店 = JSON.parse(fs.readFileSync(登记表, 'utf8')) } catch (e) { 记行('坏', 'workspace.json 解析失败：' + String(e?.message || e)) }
    const 表 = 店?.tables?.workspaces
    if (!店) { /* 上面已记 */ } else if (!表) 记行('坏', 'workspace.json 里没有 tables.workspaces')
    else {
      const 键们 = Object.keys(表)
      工作区数 = 键们.length
      const 登记集 = new Set()
      for (const k of 键们) for (const sid of 表[k].sessionIds || []) 登记集.add(String(sid).replace(/^session-/, ''))
      已登记 = 登记集.size
      for (const k of 键们) {
        const w = 表[k]
        if (!w.path || !fs.existsSync(w.path)) 记行('坏', '工作区「' + (w.title || k) + '」的目录不存在：' + w.path)
        for (const f of ['createdAt', 'updatedAt']) {
          if (w[f] !== undefined && !ISO.test(String(w[f]))) 记行('坏', '工作区「' + (w.title || k) + '」的 ' + f + ' 不是 ISO 字符串：' + JSON.stringify(w[f]))
        }
      }
      const 磁盘 = 会话们.map((s) => String(s.id).replace(/^session-/, ''))
      const 缺 = [...登记集].filter((id) => !磁盘.includes(id))
      const 漏 = 磁盘.filter((id) => !登记集.has(id))
      if (缺.length) 记行('注意', '登记表里有 ' + 缺.length + ' 个会话在磁盘上找不到：' + 缺.slice(0, 5).join(', '))
      if (漏.length) 记行('注意', 漏.length + ' 个磁盘会话没登记进任何工作区（会落在「未分组」）：' + 漏.slice(0, 5).join(', '))
      if ((店.global?.workspaceIds || []).length !== 键们.length) 记行('注意', 'global.workspaceIds 有 ' + (店.global?.workspaceIds || []).length + ' 项，实际工作区 ' + 键们.length + ' 个')
      if (!问题.length) 记行('好', '登记表与磁盘一致（' + 键们.length + ' 个工作区 / ' + 登记集.size + ' 个会话）')
    }
  }
  return { 报告, 问题数: 问题.length, 提示数: 提示.length, 会话数: 会话们.length, 工作区数 }
}

export function 修登记表() {
  if (!fs.existsSync(登记表)) throw new Error('找不到 workspace.json')
  const 店 = JSON.parse(fs.readFileSync(登记表, 'utf8'))
  const 表 = 店?.tables?.workspaces
  if (!表) throw new Error('workspace.json 里没有 tables.workspaces')
  const 会话们 = 扫会话().map((s) => ({ ...s, 头: 读首帧(s.文件).头 })).filter((s) => s.头)
  const 现在 = new Date().toISOString()
  const 改 = []
  for (const k of Object.keys(表)) {
    const w = 表[k]
    const 留 = (w.sessionIds || []).filter((sid) => 会话们.some((s) => String(s.id).replace(/^session-/, '') === String(sid).replace(/^session-/, '')))
    const 补 = 会话们
      .filter((s) => s.头.cwd === w.path)
      .map((s) => s.id)
      .filter((sid) => !留.some((x) => String(x).replace(/^session-/, '') === String(sid).replace(/^session-/, '')))
    const 新 = [...留, ...补]
    if (JSON.stringify(新) !== JSON.stringify(w.sessionIds || [])) { w.sessionIds = 新; 改.push(w.title || k) }
    for (const f of ['createdAt', 'updatedAt']) {
      if (w[f] !== undefined && !ISO.test(String(w[f]))) { w[f] = new Date(Number(w[f]) || Date.now()).toISOString(); 改.push((w.title || k) + '.' + f) }
    }
    if (w.updatedAt === undefined) w.updatedAt = 现在
  }
  if (!改.length) return { 改了: 0, 备份: '', 改动: [] }
  fs.mkdirSync(备份目录, { recursive: true })
  const 备份 = path.join(备份目录, 'workspace.' + 时间戳() + '.json')
  fs.copyFileSync(登记表, 备份)
  店.global = 店.global || {}
  店.global.workspaceIds = Object.keys(表)
  const 出 = JSON.stringify(店, null, 2)
  const 坏 = Object.keys(表).some((k) => ['createdAt', 'updatedAt'].some((f) => 表[k][f] !== undefined && !ISO.test(String(表[k][f]))))
  if (坏) throw new Error('时间戳仍有不合法项，拒绝写入')
  fs.writeFileSync(登记表, 出, { encoding: 'utf8' })
  return { 改了: 改.length, 备份, 改动: 改 }
}

export function 修缓存() {
  const 会话们 = 扫会话().map((s) => ({ ...s, 头: 读首帧(s.文件).头 })).filter((s) => s.头)
  let 修 = 0
  for (const s of 会话们) {
    const 档 = path.join(投影根, s.id + '.json')
    if (!fs.existsSync(档)) continue
    let 记录
    try { 记录 = JSON.parse(fs.readFileSync(档, 'utf8')) } catch { continue }
    const 身份 = 记录?.record?.identity
    if (!身份) continue
    const 差 = ['cwd', 'createdAt', 'isSeeded'].filter((k) => 身份[k] !== s.头[k])
    if (!差.length) continue
    for (const k of 差) 身份[k] = s.头[k]
    const 临 = 档 + '.tmp-doctor'
    fs.writeFileSync(临, JSON.stringify(记录))
    fs.renameSync(临, 档)
    修 += 1
  }
  return 修
}

// 只修「名字」：把日志里的 session/title 折出来塞进投影缓存，列表就不必等点开才显示
export function 补标题() {
  const 会话们 = 扫会话()
  const 改了 = []
  const 没得 = []
  const 已好 = []
  for (const s of 会话们) {
    const 读 = 读首帧(s.文件)
    if (读.错 || !读.头) continue
    const 标题 = 从文件读标题(s.文件)
    if (!标题) { 没得.push(s.id); continue }
    const 档 = path.join(投影根, s.id + '.json')
    let 记录 = null
    if (fs.existsSync(档)) {
      try { 记录 = JSON.parse(fs.readFileSync(档, 'utf8')) } catch { 记录 = null }
    }
    const 身份 = 记录?.record?.identity
    const 差键 = 身份 ? ['cwd', 'createdAt', 'isSeeded'].filter((k) => 身份[k] !== 读.头[k]) : ['cwd', 'createdAt', 'isSeeded']
    if (!差键.length && 读标题(s.id) === 标题) { 已好.push(s.id); continue }
    const 全文 = 读全文(fs.readFileSync(s.文件)).split('\n').filter((x) => x.length)
    let 末序 = 0
    try {
      const 末 = JSON.parse(全文[全文.length - 1])
      if (typeof 末?.seq === 'number') 末序 = 末.seq
    } catch {}
    const 新记录 = 记录 && 记录.record ? 记录 : {
      version: 7,
      record: {
        identity: {
          formatVersion: 4,
          createdAt: 读.头.createdAt,
          cwd: 读.头.cwd,
          isSeeded: !!读.头.isSeeded,
          inheritedEventCount: Math.max(0, 全文.length - 1),
        },
        rows: {},
      },
    }
    if (!新记录.record.identity) 新记录.record.identity = {}
    for (const k of ['cwd', 'createdAt', 'isSeeded']) 新记录.record.identity[k] = 读.头[k]
    if (!新记录.record.rows) 新记录.record.rows = {}
    新记录.record.rows.title = { ver: 1, seq: 末序, val: 标题 }
    if (!新记录.record.rows.sessionListMetadata) {
      新记录.record.rows.sessionListMetadata = { ver: 1, seq: 末序, val: { blank: false, lastPromptAt: null } }
    }
    if (fs.existsSync(档)) {
      fs.mkdirSync(备份目录, { recursive: true })
      fs.copyFileSync(档, path.join(备份目录, s.id + '.cache.' + 时间戳() + '.json'))
    }
    fs.mkdirSync(投影根, { recursive: true })
    const 临 = 档 + '.tmp-doctor'
    fs.writeFileSync(临, JSON.stringify(新记录))
    fs.renameSync(临, 档)
    改了.push({ id: s.id, 标题 })
  }
  return { 改了, 没得, 已好 }
}

export async function 重写帧(id) {
  const s = 扫会话().find((x) => String(x.id).replace(/^session-/, '') === String(id).replace(/^session-/, ''))
  if (!s) throw new Error('找不到会话 ' + id)
  const 读 = 读首帧(s.文件)
  if (!读.错 && 读.多带 === 0 && 读.帧数 > 1) return { 动: false, 说明: '首帧已经只含 header 一行，不需要重写' }
  const buf = fs.readFileSync(s.文件)
  const 全文 = 读全文(buf)
  const 行们 = 全文.split('\n').filter((x) => x.length)
  let 头
  try { 头 = JSON.parse(行们[0]) } catch (e) { throw new Error('第一行不是合法 JSON，header 已经损坏，只能从备份恢复') }
  const 事件 = []
  for (let i = 1; i < 行们.length; i += 1) {
    try { 事件.push(JSON.parse(行们[i])) } catch { throw new Error(`第 ${i + 1} 行不是合法 JSON，整份重写会丢内容，已放弃`) }
  }
  fs.mkdirSync(备份目录, { recursive: true })
  const 备份 = path.join(备份目录, s.id + '.' + 时间戳() + '.zstd')
  fs.copyFileSync(s.文件, 备份)
  const 临 = s.文件 + '.tmp-doctor'
  写会话(头, 事件, 临)
  const 查前缀 = 读首帧(临)
  if (查前缀.错 || 查前缀.多带 !== 0) {
    fs.rmSync(临, { force: true })
    throw new Error('重写出来的首帧不合格，已放弃（原文件未动）：' + (查前缀.错 || ('多带 ' + 查前缀.多带 + ' 字节')))
  }
  fs.renameSync(临, s.文件)
  const 宿主 = await 校验(s.文件).catch((e) => ({ 问题: [String(e?.message || e)] }))
  return { 动: true, 说明: `已重写 ${s.id}：${事件.length} 事件 / ${Math.ceil(事件.length / 每帧行数) + 1} 帧`, 备份, 宿主 }
}

export function 注册体检工具(ctx) {
  if (!ctx?.tools?.register) {
    记('没有 tools 服务，session_doctor 跳过')
    return
  }
  ctx.tools.register({
    name: 'session_doctor',
    description:
      '会话体检：查「会话在面板里不见了 / 显示未命名 / 打不开 / 登记表坏了」的四类原因。\n'
      + '① 帧结构（首帧必须独立解出一行 header）② 位置（header.cwd 要对上所在目录）\n'
      + '③ 标题缓存（投影缓存的 identity 要和 header 一致）④ 登记表（workspace.json 的 sessionIds 与时间戳）\n'
      + 'action=scan 只看不动；fix-store 按磁盘重排 sessionIds 并规范时间戳；fix-cache 同步缓存 cwd；'
      + 'reframe 重写首帧不干净的会话（先备份再写，写完用宿主校验器验）。动手前请先退出宿主。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['scan', 'fix-store', 'fix-cache', 'reframe'], description: '默认 scan' },
        sessionId: { type: 'string', description: 'reframe 时必填：会话 id（带不带 session- 前缀都行）' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const 动作 = String(args?.action || 'scan').trim()
      const 开头 = () => {
        const r = 体检()
        return { 报告: r.报告, 问题数: r.问题数, 提示数: r.提示数, 头: `会话 ${r.会话数} 个 / 工作区 ${r.工作区数} 个` }
      }
      if (动作 === 'scan') {
        const r = 开头()
        const 尾 = r.问题数 ? `\n结论：${r.问题数} 处需要处理（另有 ${r.提示数} 条提示）。` : `\n结论：没有会让会话消失或打不开的问题${r.提示数 ? `；${r.提示数} 条提示不影响使用` : ''}。`
        return ['== 会话体检 ==', r.头, ...r.报告, 尾].join('\n')
      }
      if (动作 === 'fix-store') {
        const r = 修登记表()
        return r.改了 ? `登记表已修正 ${r.改了} 项：${r.改动.join('、')}\n备份：${r.备份}\n重启宿主后生效。` : '登记表不需要改。'
      }
      if (动作 === 'fix-cache') {
        const n = 修缓存()
        return n ? `已同步 ${n} 个会话的标题缓存 cwd。重启宿主后标题立刻正确。` : '标题缓存都和日志对得上，不需要改。'
      }
      if (动作 === 'reframe') {
        const r = await 重写帧(args?.sessionId)
        if (!r.动) return r.说明
        const 坏 = Array.isArray(r.宿主?.问题) ? r.宿主.问题.length : 0
        return `${r.说明}\n备份：${r.备份}\n宿主校验：${坏 ? '有问题 → ' + r.宿主.问题.slice(0, 3).join('；') : '通过'}`
      }
      return '未知 action：' + 动作
    },
  })
}

export const __体检 = { 读首帧, 编根, 帧们 }
