/**
 * @name 雀乐（indie.cn）音源
 * @description 源自雀乐独立音乐社区 https://www.indie.cn/ ，支持专辑歌单浏览、专辑内歌曲、播放地址、封面与歌词；站内歌曲搜索需登录态，未登录时搜索结果为空。
 * @version 1.0.0
 * @author 阿正
 * @homepage https://www.indie.cn/
 */
(function () {
  'use strict'

  var EVENT_NAMES = (globalThis.lx && globalThis.lx.EVENT_NAMES) || {}
  var request = globalThis.lx && globalThis.lx.request
  var on = globalThis.lx && globalThis.lx.on
  var send = globalThis.lx && globalThis.lx.send
  var env = globalThis.lx && globalThis.lx.env
  if (!request || !on || !send) throw new Error('播放器未提供 LX 音源接口')

  var API = 'https://www.indie.cn/queyueapi'
  var UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) lx-music/1.0.0'
  var TIMEOUT = 15000

  // 洛雪音源标识（单源，key 用 indie，展示名在 inited 里配置）
  var SOURCE_KEY = 'indie'

  /* ============================ 工具 ============================ */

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
    var url = API + path + (qs ? '?' + qs : '')
    return httpFetch(url).then(function (resp) {
      var data = parseJson(resp.body)
      if (data && (data.code === 401 || data.code === 403)) throw new Error('需要登录态（' + (data.message || '授权过期') + '）')
      if (data && Number(data.code) !== 200) throw new Error(data.message || ('接口错误 code=' + data.code))
      return data.data
    })
  }

  // "03:06" -> 186（秒）；解析失败返回 0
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

  function trim (v) { return v == null ? '' : String(v).trim() }

  /* ====================== 歌曲/歌单模型 ====================== */

  // 站内歌曲 -> 洛雪歌曲结构
  // 站内字段：id, title, artist, album, src, pic, lrc, journalNo, songNo, duration
  function toSong (raw) {
    return {
      id: trim(raw.id),
      songmid: trim(raw.id),
      name: trim(raw.title),
      singer: trim(raw.artist),
      album: trim(raw.album),
      albumId: trim(raw.journalNo),
      pic: trim(raw.pic),
      lrc: trim(raw.lrc),
      src: trim(raw.src),
      interval: toDuration(raw.duration),
      source: SOURCE_KEY
    }
  }

  // 站内专辑（期刊）-> 洛雪歌单结构
  // 站内字段：id, journalNo, title, image, tags, summary, date, editor
  function toSongSheet (raw) {
    return {
      id: trim(raw.journalNo) || trim(raw.id),
      name: trim(raw.title),
      coverImg: trim(raw.image),
      desc: trim(raw.summary),
      playCount: '',
      songCount: '',
      source: SOURCE_KEY,
      tags: (raw.tags || []).join('、'),
      date: trim(raw.date),
      editor: trim(raw.editor)
    }
  }

  /* ====================== 数据获取方法 ====================== */

  // 搜索歌曲：站内 fuzzy/song 需登录，未登录返回空列表并给出提示
  function searchSongs (keyword, page, limit) {
    page = page || 1
    limit = limit || 30
    return apiGet('/music/search/fuzzy/song', { keyword: keyword, pageNum: page, pageSize: limit })
      .then(function (list) {
        return (Array.isArray(list) ? list : []).map(toSong)
      })
      .catch(function () {
        // 站内歌曲搜索要求登录，音源侧不提供账号；这里返回空，由播放器展示无结果
        return []
      })
  }

  // 搜索专辑（期刊）：站内 fuzzy/journal 需登录，未登录返回空
  function searchSongSheets (keyword, page, limit) {
    page = page || 1
    limit = limit || 30
    return apiGet('/music/search/fuzzy/journal', { keyword: keyword, pageNum: page, pageSize: limit })
      .then(function (data) {
        var rows = (data && Array.isArray(data.rows)) ? data.rows : (Array.isArray(data) ? data : [])
        return rows.map(toSongSheet)
      })
      .catch(function () { return [] })
  }

  // 首页/排行榜：专辑期刊列表（全部、按标签）
  function getJournalList (page, limit, categoryId) {
    return apiGet('/music/journal/list', {
      categoryId: categoryId || '',
      journalNoRange: '',
      pageNum: page || 1,
      pageSize: limit || 30
    }).then(function (data) {
      var rows = (data && Array.isArray(data.rows)) ? data.rows : (Array.isArray(data) ? data : [])
      return rows.map(toSongSheet)
    })
  }

  // 推荐合集
  function getRecommendSheets () {
    return apiGet('/music/journal/recommend').then(function (list) {
      return (Array.isArray(list) ? list : []).map(toSongSheet)
    })
  }

  // 歌单内歌曲：按专辑编号（journalNo）取全部曲目
  function getSheetSongs (sheetId) {
    var no = trim(sheetId)
    if (!no) return Promise.reject(new Error('歌单编号为空'))
    return apiGet('/music/song/getByJournalNo/' + no).then(function (list) {
      return (Array.isArray(list) ? list : []).map(toSong)
    })
  }

  // 随机一批歌曲（用于“随机推荐”类列表兜底）
  function getRandomSongs (count) {
    return apiGet('/music/song/random/' + (count || 20)).then(function (list) {
      return (Array.isArray(list) ? list : []).map(toSong)
    })
  }

  /* ====================== 播放/封面/歌词 ====================== */

  function handleMusicUrl (musicInfo) {
    var url = trim(musicInfo && musicInfo.src)
    if (url && /^https?:\/\/[^\s]+$/i.test(url)) return Promise.resolve(url)
    // 兜底：按专辑编号重新拉取，匹配同曲
    var sheetId = trim(musicInfo && musicInfo.albumId)
    if (!sheetId) return Promise.reject(new Error('缺少歌曲播放地址'))
    return getSheetSongs(sheetId).then(function (songs) {
      var hit = songs.find(function (s) { return s.id === musicInfo.id || s.name === musicInfo.name })
      if (hit && hit.src) return hit.src
      throw new Error('该歌曲暂无可播音频')
    })
  }

  function handlePic (musicInfo) {
    var pic = trim(musicInfo && musicInfo.pic)
    if (pic) return Promise.resolve(pic)
    return Promise.reject(new Error('暂无封面'))
  }

  function handleLyric (musicInfo) {
    var lrcUrl = trim(musicInfo && musicInfo.lrc)
    var empty = { lyric: '', tlyric: '', rlyric: '', lxlyric: '' }
    if (!lrcUrl) return Promise.resolve(empty)
    return httpFetch(lrcUrl).then(function (resp) {
      var text = resp.body
      if (typeof text !== 'string') {
        // 部分宿主返回 buffer，按 UTF-8 解码
        try {
          var utils = globalThis.lx && globalThis.lx.utils
          if (utils && utils.buffer) text = utils.buffer.bufToString(resp.body, 'utf-8')
          else text = String(resp.body)
        } catch (_) { text = String(resp.body || '') }
      }
      return { lyric: trim(text), tlyric: '', rlyric: '', lxlyric: '' }
    }).catch(function () { return empty })
  }

  /* ====================== 事件注册 ====================== */

  on(EVENT_NAMES.request, function (data) {
    var action = data.action
    var info = data.info || {}
    var musicInfo = info.musicInfo || {}

    switch (action) {
      // 歌曲搜索
      case 'musicSearch':
      case 'search':
        return searchSongs(info.keyword || info.name || '', info.page || 1, info.limit || 30)
          .then(function (list) { return { list: list, total: list.length } })

      // 歌单（专辑）搜索
      case 'sheetSearch':
      case 'playlistSearch':
        return searchSongSheets(info.keyword || info.name || '', info.page || 1, info.limit || 30)
          .then(function (list) { return { list: list, total: list.length } })

      // 首页专辑/歌单列表（排行榜位）
      case 'homeList':
      case 'sheetList':
      case 'songSheetList':
        return getJournalList(info.page || 1, info.limit || 30, info.categoryId || '')
          .then(function (list) { return { list: list, total: list.length } })

      // 推荐歌单
      case 'recommendSheet':
      case 'sheetRecommend':
        return getRecommendSheets().then(function (list) { return { list: list, total: list.length } })

      // 歌单详情（歌单内歌曲）
      case 'sheetDetail':
      case 'songSheetDetail':
      case 'playlistDetail':
        return getSheetSongs(info.id || info.sheetId || info.songSheetId)
          .then(function (list) { return { list: list, source: SOURCE_KEY } })

      // 随机歌曲
      case 'randomSongs':
        return getRandomSongs(info.count || 20).then(function (list) { return { list: list } })

      // 播放地址
      case 'musicUrl':
        return handleMusicUrl(musicInfo)

      // 封面
      case 'pic':
        return handlePic(musicInfo)

      // 歌词
      case 'lyric':
        return handleLyric(musicInfo)

      default:
        return Promise.reject(new Error('不支持的操作: ' + action))
    }
  })

  /* ====================== 初始化 ====================== */

  send(EVENT_NAMES.inited, {
    status: true,
    openDevTools: false,
    sources: {
      indie: {
        name: '雀乐',
        type: 'music',
        actions: ['musicUrl', 'pic', 'lyric'],
        qualitys: ['128k'],
        // 扩展能力：专辑歌单浏览（宿主支持时生效）
        sheetActions: ['sheetDetail', 'sheetList', 'sheetSearch', 'recommendSheet']
      }
    }
  })
})()
