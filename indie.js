/**
 * @name 雀乐（indie.cn）洛雪音源
 * @description 对接雀乐独立音乐社区 https://www.indie.cn/ 。洛雪官方音源仅支持取链（musicUrl/lyric/pic），本源挂在标准源位做同名曲目兜底取链；站内搜索需登录态，未登录不可用。
 * @version 2.0.0
 * @author 阿正
 * @homepage https://www.indie.cn/
 */
(function () {
  'use strict'

  var LX = globalThis.lx
  if (!LX || !LX.EVENT_NAMES || typeof LX.on !== 'function' || typeof LX.send !== 'function' || typeof LX.request !== 'function') {
    throw new Error('播放器未提供 LX 音源接口')
  }
  var EVENT_NAMES = LX.EVENT_NAMES
  var request = LX.request
  var on = LX.on
  var send = LX.send

  var API = 'https://www.indie.cn/queyueapi'
  var UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) lx-music/2.0.0'
  var TIMEOUT = 12000
  var POOL_TTL = 30 * 60 * 1000
  var POOL_SIZE = 15

  /* ------------------------------ 网络 ------------------------------ */

  function httpFetch (url, options) {
    options = options || { method: 'GET' }
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('请求超时')) }, TIMEOUT)
      var headers = Object.assign({
        'User-Agent': UA,
        'device_type': 'web',
        'Referer': 'https://www.indie.cn/'
      }, options.headers || {})
      request(url, Object.assign({}, options, { headers: headers }), function (err, resp) {
        clearTimeout(timer)
        if (err) return reject(err)
        resp = resp || {}
        if (resp.body === undefined) resp.body = (resp.data !== undefined ? resp.data : '')
        resolve(resp)
      })
    })
  }

  function parseJson (body) {
    if (body == null) throw new Error('接口返回为空')
    if (typeof body === 'object') return body
    try { return JSON.parse(body) } catch (_) { throw new Error('接口未返回 JSON') }
  }

  function apiGet (path, query) {
    var qs = ''
    if (query) {
      qs = Object.keys(query).filter(function (k) {
        return query[k] !== undefined && query[k] !== null && query[k] !== ''
      }).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(query[k])
      }).join('&')
    }
    return httpFetch(API + path + (qs ? '?' + qs : '')).then(function (resp) {
      var data = parseJson(resp.body)
      if (data && Number(data.code) !== 200) throw new Error(data.message || ('接口错误 code=' + data.code))
      return data.data
    })
  }

  /* ---------------------------- 曲目池缓存 ---------------------------- */

  var pool = []
  var poolTime = 0
  var poolPromise = null

  function toSong (raw) {
    return {
      id: String(raw.id == null ? '' : raw.id),
      name: trim(raw.title),
      singer: trim(raw.artist),
      album: trim(raw.album),
      albumId: trim(raw.journalNo),
      pic: trim(raw.pic),
      lrc: trim(raw.lrc),
      src: trim(raw.src),
      interval: toDuration(raw.duration)
    }
  }

  function loadPool () {
    if (poolPromise) return poolPromise
    poolPromise = apiGet('/music/journal/list', { pageNum: 1, pageSize: POOL_SIZE })
      .then(function (data) {
        var rows = (data && Array.isArray(data.rows)) ? data.rows : (Array.isArray(data) ? data : [])
        var nos = rows.map(function (r) { return trim(r.journalNo) }).filter(Boolean)
        // 逐期取曲，单期失败不影响整体
        return Promise.all(nos.map(function (no) {
          return apiGet('/music/song/getByJournalNo/' + no)
            .then(function (list) { return (Array.isArray(list) ? list : []).map(toSong) })
            .catch(function () { return [] })
        }))
      })
      .then(function (lists) {
        var songs = []
        lists.forEach(function (l) { songs = songs.concat(l) })
        // 随机曲补充
        return apiGet('/music/song/random/20')
          .then(function (list) {
            songs = songs.concat((Array.isArray(list) ? list : []).map(toSong))
            return songs
          })
          .catch(function () { return songs })
      })
      .then(function (songs) {
        pool = songs
        poolTime = Date.now()
        poolPromise = null
        return pool
      })
      .catch(function (e) {
        poolPromise = null
        throw e
      })
    return poolPromise
  }

  function ensurePool () {
    if (pool.length && Date.now() - poolTime < POOL_TTL) return Promise.resolve(pool)
    return loadPool()
  }

  function norm (v) {
    return String(v || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
  }

  function matchSong (name, singer) {
    var nName = norm(name)
    var nSinger = norm(singer)
    if (!nName) return null
    var exact = null, partial = null
    for (var i = 0; i < pool.length; i++) {
      var s = pool[i]
      var sn = norm(s.name)
      if (!sn) continue
      if (sn === nName) {
        if (!nSinger || norm(s.singer) === nSinger) return s
        exact = exact || s
      } else if (sn.indexOf(nName) >= 0 || nName.indexOf(sn) >= 0) {
        if (!nSinger || norm(s.singer).indexOf(nSinger) >= 0 || nSinger.indexOf(norm(s.singer)) >= 0) {
          partial = partial || s
        }
      }
    }
    return exact || partial
  }

  /* ------------------------------ 工具 ------------------------------ */

  function trim (v) { return v == null ? '' : String(v).trim() }

  function toDuration (value) {
    if (!value) return 0
    var s = String(value)
    if (s.indexOf(':') >= 0) {
      var parts = s.split(':').map(Number)
      var sec = 0
      parts.forEach(function (n) { sec = sec * 60 + (isNaN(n) ? 0 : n) })
      return sec
    }
    var n = Number(s)
    return n > 10000 ? Math.round(n / 1000) : (n || 0)
  }

  var HTTP_URL = /^https?:\/\/[^\s]+$/i

  /* ---------------------------- 取链处理 ---------------------------- */

  function resolveSong (musicInfo) {
    // 条目本身已带 indie 直链/封面/歌词，直接用
    var direct = {
      src: trim(musicInfo.src),
      pic: trim(musicInfo.pic),
      lrc: trim(musicInfo.lrc),
      name: trim(musicInfo.name),
      singer: trim(musicInfo.singer),
      albumId: trim(musicInfo.albumId)
    }
    if (direct.src && HTTP_URL.test(direct.src)) return Promise.resolve(direct)
    return ensurePool().then(function () {
      var hit = matchSong(direct.name, direct.singer)
      if (hit) return hit
      throw new Error('雀乐曲库未匹配到该曲目')
    })
  }

  function handleMusicUrl (musicInfo) {
    return resolveSong(musicInfo).then(function (song) {
      if (song.src && HTTP_URL.test(song.src)) return song.src
      throw new Error('该曲目暂无可播音频')
    })
  }

  function handlePic (musicInfo) {
    return resolveSong(musicInfo).then(function (song) {
      if (song.pic && HTTP_URL.test(song.pic)) return song.pic
      throw new Error('暂无封面')
    })
  }

  function handleLyric (musicInfo) {
    var empty = { lyric: '', tlyric: null, rlyric: null, lxlyric: null }
    return resolveSong(musicInfo).then(function (song) {
      if (!song.lrc || !HTTP_URL.test(song.lrc)) return empty
      return httpFetch(song.lrc).then(function (resp) {
        var text = resp.body
        if (typeof text !== 'string') {
          try { text = LX.utils.buffer.bufToString(resp.body, 'utf-8') } catch (_) { text = String(resp.body || '') }
        }
        return { lyric: trim(text), tlyric: null, rlyric: null, lxlyric: null }
      })
    }).catch(function () { return empty })
  }

  /* ---------------------------- 事件注册 ---------------------------- */

  on(EVENT_NAMES.request, function (data) {
    var action = data.action
    var musicInfo = (data.info && data.info.musicInfo) || {}
    switch (action) {
      case 'musicUrl':
        return handleMusicUrl(musicInfo)
      case 'pic':
        return handlePic(musicInfo)
      case 'lyric':
        return handleLyric(musicInfo)
      default:
        return Promise.reject(new Error('不支持的操作: ' + action))
    }
  })

  /* ---------------------------- 初始化 ---------------------------- */
  // 洛雪官方仅识别 kw/kg/tx/wy/mg/local 六个标准源位：
  //  - wy 位：仅 musicUrl，作为网易云曲目的雀乐兜底取链
  //  - local 位：musicUrl/lyric/pic
  send(EVENT_NAMES.inited, {
    status: true,
    openDevTools: false,
    sources: {
      wy: {
        name: '雀乐兜底(网易云位)',
        type: 'music',
        actions: ['musicUrl'],
        qualitys: ['128k']
      },
      local: {
        name: '雀乐',
        type: 'music',
        actions: ['musicUrl', 'lyric', 'pic'],
        qualitys: []
      }
    }
  })
})()
