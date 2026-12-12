import Foundation
import Testing
@testable import EmbyScopeCore

struct ModelTests {
  @Test func cacheSummarySeparatesProtectedAndRemovableRecords() throws {
    #expect(CacheSummary.size(0) == "0 字节")
    let json = #"{"databaseBytes":8192,"reusableBytes":4096,"categories":[{"id":"douban","count":5,"removable":2,"bytes":1200,"busy":false},{"id":"marked","count":10,"removable":0,"bytes":3700,"busy":false}]}"#
    let result = try JSONDecoder().decode(CacheSummary.self, from: Data(json.utf8))
    #expect(result.categories[0].label == "可清理 2 条")
    #expect(result.categories[1].label == "保留")
  }
  @Test func homeWithoutTraktAccountUsesOneSeparator() throws {
    let data = #"{"configured":false,"connected":false,"offline":true,"state":"idle","counts":{"recent":0,"watched":0,"playback":0}}"#
    let status = try JSONDecoder().decode(TraktStatus.self, from: Data(data.utf8))
    #expect(status.homeSubtitle == "Trakt · 同一部剧展示最近看过的一集")
  }
  @Test func watchlistPickDoesNotInventMissingMetadata() throws {
    let input = #"{"choice":{"id":"1","title":"想看的电影","type":"Movie","genres":[],"origin":{"kind":"manual"},"note":"","sourceAvailable":false},"count":1,"total":1,"genres":[]}"#
    let result = try JSONDecoder().decode(WatchlistPick.self, from: Data(input.utf8))
    #expect(result.choice?.summary == "电影")
    #expect(result.choice?.resource == nil)
  }
  @Test func ratingComparisonKeepsFiveAndTenPointScalesSeparate() throws {
    let json = #"{"link":{"title":"电影","type":"Movie","providerIds":{"tmdb":"77"}},"personal":4,"douban":{"value":8.4,"canRefresh":true},"tmdb":{"value":null,"canRefresh":false},"configured":true,"offline":false}"#
    let result = try JSONDecoder().decode(RatingComparison.self, from: Data(json.utf8))
    #expect(result.personal == 4)
    #expect(result.douban.label == "8.4 / 10")
    #expect(result.tmdb.label == "暂无评分")
    #expect(result.tmdbHint == nil)
  }
  @Test func annualCountsAndMemoryDoNotMergeSources() throws {
    let summary = #"{"total":2,"movies":1,"series":0,"unknown":1,"months":[2,0,0,0,0,0,0,0,0,0,0,0]}"#
    let input = #"{"year":"2025","years":["2025"],"timeZone":"UTC","trakt":\#(summary),"douban":\#(summary),"ratings":[1,0,0,1,0,0],"favorites":[],"ignoredTraktDates":1,"ignoredDoubanDates":0}"#
    let report = try JSONDecoder().decode(AnnualReport.self, from: Data(input.utf8))
    #expect(report.douban.details.contains("未分类 1"))
    #expect(report.peak == 2)
    #expect(report.months.count == 12)
    #expect(report.months.first?.id == "2025-01")
    #expect(report.months.last?.id == "2025-12")
    #expect(report.months.first?.trakt == 2)
    #expect(report.months.first?.douban == 2)
    let memory = #"{"id":"douban:10","key":"10","source":"douban","title":"回忆","date":"2025-04-08","type":"Movie","rating":5}"#
    let item = try JSONDecoder().decode(AnniversaryList.Memory.self, from: Data(memory.utf8))
    #expect(item.subtitle == "豆瓣 · 电影 · 我的评分 5 / 5")
  }
  @Test func libraryChangesUseLocalCalendarDayAcrossDaylightSaving() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "America/New_York"))
    let day = try Date("2026-03-08T14:00:00Z", strategy: .iso8601)
    let range = LibraryChanges.dayRange(day, calendar: calendar)
    #expect(range["from"] == "2026-03-08T05:00:00Z")
    #expect(range["until"] == "2026-03-09T04:00:00Z")
  }
  @Test func linkedWatchlistShowsConfirmedIdentityWithoutReplacingUserTitle() throws {
    let input = #"{"origin":{"kind":"manual"},"title":"我的备注名","originalTitle":"我的备注名","type":"Movie","link":{"title":"片库片名","type":"Movie","providerIds":{"tmdb":"12","imdb":"tt03"}}}"#
    let work = try JSONDecoder().decode(WatchlistEntry.Work.self, from: Data(input.utf8))
    #expect(work.title == "我的备注名")
    #expect(work.link?.identity == "IMDB tt03 · TMDB 12")
  }
  @Test func traktLocalizedTitlesPreserveOriginalAndEpisodePosition() throws {
    var fields: [String: Any] = ["id": "episode:1", "type": "episode", "title": "Pilot", "showTitle": "Original Show", "season": 1, "episode": 2]
    func item() throws -> TraktItem {
      try JSONDecoder().decode(TraktItem.self, from: JSONSerialization.data(withJSONObject: fields))
    }
    #expect(try item().displayTitle == "Original Show")
    fields["localizedTitle"] = "中文剧名"
    #expect(try item().displayTitle == "中文剧名")
    #expect(try item().subtitle == "第 1 季 · 第 2 集 · Pilot")
    #expect(try item().title == "Pilot")
    fields = ["id": "movie:1", "type": "movie", "title": "Original Movie"]
    #expect(try item().displayTitle == "Original Movie")
    fields["localizedTitle"] = "中文电影"
    #expect(try item().displayTitle == "中文电影")
  }
  @Test func doubanImportedCommentIsPreservedAndIdenticalIntroIsFlagged() throws {
    let data: [String: Any] = ["id": "123", "type": "Movie", "title": "测试电影", "comment": "导演 / 年份", "intro": "导演 / 年份"]
    let item = try JSONDecoder().decode(DoubanItem.self, from: JSONSerialization.data(withJSONObject: data))
    #expect(item.commentNeedsReview)
    #expect(item.comment == "导演 / 年份")
    #expect(item.ratingLabel == "未评分")
  }
  @Test func serverUpdateMetadataKeepsAttemptsSeparateFromSuccessfulCache() throws {
    var fields: [String: Any] = ["id": "s", "name": "模拟", "url": "http://example.invalid", "status": "offline",
      "nsfw": false, "lightMinutes": 60, "fullHours": 24, "syncing": false,
      "datasets": ["catalog": ["available": true, "updatedAt": "2026-10-22T02:00:00.000Z", "stale": true, "error": "请求超时"]]]
    let old = try JSONDecoder().decode(Server.self, from: JSONSerialization.data(withJSONObject: fields))
    #expect(old.attemptedAt == nil)
    #expect(old.catalogProgress == nil)
    #expect(old.episodeSync == nil)
    fields["attemptedAt"] = "2026-10-23T02:00:00.000Z"
    fields["catalogProgress"] = ["directories": 3, "discovered": 8, "items": 12]
    fields["episodeSync"] = ["completed": 20, "series": 40, "failed": 2, "knownEpisodes": 100, "syncing": true, "stale": true]
    let server = try JSONDecoder().decode(Server.self, from: JSONSerialization.data(withJSONObject: fields))
    #expect(server.attemptedAt != server.datasets["catalog"]?.updatedAt)
    #expect(server.datasets["catalog"]?.error == "请求超时")
    #expect(server.catalogProgress?.items == 12)
    #expect(server.episodeSync?.syncing == true)
    #expect(server.episodeSync?.failed == 2)
  }
  func media(_ fields: [String: Any]) throws -> Media {
    try JSONDecoder().decode(Media.self, from: JSONSerialization.data(withJSONObject: fields))
  }
  @Test func testCompositeIdentityAndUnknownProgress() throws {
    let a = try media(["id": "same", "serverId": "a", "title": "电影"])
    let b = try media(["id": "same", "serverId": "b", "title": "电影"])
    #expect(a.key != b.key)
    #expect(a.progress == nil)
    #expect(try media(["id": "x", "serverId": "a", "title": "电影", "runtimeTicks": 0, "positionTicks": 0]).progress == nil)
    #expect(try media(["id": "x", "serverId": "a", "title": "电影", "runtimeTicks": 100, "positionTicks": 150]).progress == 1)
  }
  @Test func testSensitiveSourceProtectsAggregatedPoster() throws {
    let movie = try media(["id": "x", "serverId": "a", "title": "电影", "nsfw": false, "sources": [["id": "x", "serverId": "b", "title": "电影", "nsfw": true]]])
    #expect(movie.sensitive)
  }
  @Test func testPathKeepsItemAsOneComponent() async throws {
    let item = try media(["id": "a/b?中文", "serverId": "server", "title": "电影"])
    let client = APIClient(port: 1234, key: "fixture")
    let path = await client.itemPath(item)
    #expect(path == "api/items/server/a%2Fb%3F%E4%B8%AD%E6%96%87")
  }
  @Test func testPlaceholderMetadataIsHidden() throws {
    let item = try media(["id": "x", "serverId": "a", "title": "电影", "year": 0, "rating": 0, "type": "Movie"])
    #expect(item.metadata == "电影")
    let valid = try media(["id": "x", "serverId": "a", "title": "电影", "year": 2026, "rating": 8.5, "type": "Movie"])
    #expect(valid.metadata == "2026  ·  电影  ·  8.5 分")
  }
  @Test func testPlaybackSnapshotExpiresAndAcceptsMissingProxy() throws {
    let now = Date(timeIntervalSince1970: 1792560000)
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let data: [String: Any] = ["serverId": "a", "serverName": "甲", "nsfw": false, "available": true, "stale": false, "checkedAt": formatter.string(from: now), "sessions": []]
    let source = try JSONDecoder().decode(PlaybackResponse.Source.self, from: JSONSerialization.data(withJSONObject: data))
    #expect(source.isFresh(at: now.addingTimeInterval(30)))
    #expect(!source.isFresh(at: now.addingTimeInterval(61)))
    #expect(!source.isFresh(at: now.addingTimeInterval(-1)))
  }
  @Test func testPlaybackProgressUsesReportedValuesOnly() throws {
    func session(_ position: Double?, _ duration: Double?) throws -> PlaybackResponse.Session {
      var fields: [String: Any] = ["id": "session", "itemId": "item", "title": "模拟播放", "state": "playing"]
      fields["positionTicks"] = position
      fields["runtimeTicks"] = duration
      return try JSONDecoder().decode(PlaybackResponse.Session.self, from: JSONSerialization.data(withJSONObject: fields))
    }
    let valid = try session(87529109941, 97129040000)
    #expect(valid.progressLabel == "2:25:52 / 2:41:52")
    #expect(valid.progress != nil && valid.progress! > 0.9)
    #expect(try session(nil, 600000000).progress == nil)
    #expect(try session(nil, nil).progressLabel == "未知 / 未知")
    #expect(try session(0, 0).progress == nil)
    #expect(try session(-1, 100).progress == nil)
    #expect(try session(200, 100).progress == 1)
    #expect(try session(0, 600000000).progressLabel == "0:00 / 1:00")
  }
  @Test func testUnknownDateIsNotFabricated() {
    #expect(displayDate(nil) == "时间未知")
    #expect(displayDate("not-a-date") == "时间未知")
    #expect(displayDate("2026-10-20T12:00:00.000Z") != "时间未知")
  }
  @Test func compatibilityLabelsNeverClaimPlayingOrStoppedAndExpireLocally() throws {
    let now = Date(timeIntervalSince1970: 1792560000)
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    func source(_ status: String, observed: Date = now, stale: Bool = false) throws -> PlaybackResponse.Source {
      let data: [String: Any] = ["serverId": "a", "serverName": "极影视", "nsfw": false,
        "mode": "activity", "activityStatus": status, "available": true, "stale": stale,
        "maxAgeSeconds": 35, "checkedAt": formatter.string(from: now),
        "sessions": status == "activity" ? [["id": "x", "itemId": "x", "title": "模拟片名", "state": "activity", "observedAt": formatter.string(from: observed)]] : []]
      return try JSONDecoder().decode(PlaybackResponse.Source.self, from: JSONSerialization.data(withJSONObject: data))
    }
    #expect(try source("warming").activityLabel(at: now) == "观察中，等待连续样本")
    #expect(try source("no_activity").activityLabel(at: now) == "未检测到播放活动")
    #expect(try source("unknown").activityLabel(at: now) == "状态未知")
    #expect(try source("activity").activityLabel(at: now) == "检测到播放活动")
    #expect(try source("activity").sessions[0].progress == nil)
    #expect(try source("activity").activityLabel(at: now.addingTimeInterval(36)) == "状态未知")
    #expect(try source("activity", observed: now.addingTimeInterval(-60)).activityLabel(at: now) == "状态未知")
    #expect(try source("activity", stale: true).activityLabel(at: now) == "状态未知")
    #expect(try source("activity", observed: now.addingTimeInterval(1)).activityLabel(at: now) == "状态未知")
  }
  @Test func testResourceEvidenceDoesNotClaimPhysicalCopies() throws {
    func resource(_ path: String, stale: Bool = false) throws -> Resources {
      try JSONDecoder().decode(Resources.self, from: JSONSerialization.data(withJSONObject: [
        "locations": [["path": path, "label": "位置"]], "hiddenRemote": false, "stale": stale
      ]))
    }
    let local = try resource("/media/video.strm")
    #expect(resourceComparison(leftServer: "a", rightServer: "a", left: local, right: local).contains("重复入库"))
    #expect(resourceComparison(leftServer: "a", rightServer: "b", left: local, right: local).contains("不能据此认定"))
    #expect(resourceComparison(leftServer: "a", rightServer: "a", left: local, right: try resource("/other/video.strm", stale: true)).hasPrefix("旧缓存线索"))
    #expect(resourceComparison(leftServer: "a", rightServer: "b", left: local, right: nil).contains("证据不足"))
    let directory = try resource("/media/series")
    #expect(resourceComparison(leftServer: "a", rightServer: "a", left: directory, right: directory).contains("目录或未知类型"))
    #expect(!resourceComparison(leftServer: "a", rightServer: "a", left: directory, right: directory).contains("重复入库"))
    #expect(resourceComparison(leftServer: "a", rightServer: "a", left: directory, right: local).contains("证据不足"))
    let namedDirectory = try resource("/media/movie.mkv/")
    #expect(resourceComparison(leftServer: "a", rightServer: "a", left: namedDirectory, right: namedDirectory).contains("目录或未知类型"))
    let mixed = try JSONDecoder().decode(Resources.self, from: JSONSerialization.data(withJSONObject: [
      "locations": [["path": "/media/series", "label": "目录"], ["path": "/media/a.mkv", "label": "文件"]], "hiddenRemote": false
    ]))
    #expect(!resourceComparison(leftServer: "a", rightServer: "a", left: mixed, right: directory).contains("重复入库"))
    #expect(resourceComparison(leftServer: "a", rightServer: "a", left: mixed, right: try resource("/media/b.mkv")).contains("未确认有多份"))
  }
  @Test func testSupplementalEvidenceSurvivesDetailDecoding() throws {
    let item = try media(["id": "a", "serverId": "s", "title": "电影", "comparison": [
      "label": "元数据待核对", "reasons": ["编号未关联"], "counts": ["candidate": 0, "distinct": 0, "unknown": 1],
      "hasMetadata": true, "supplemental": true, "truncated": false,
      "pairs": [["leftKey": "s:a", "rightKey": "s:b", "kind": "unknown", "reason": "不能推定同一作品", "basis": ["完整标题及年份相同"]]]
    ]])
    #expect(item.comparison?.supplemental == true)
    #expect(item.comparison?.pairs.first?.basis == ["完整标题及年份相同"])
    #expect(item.comparison?.counts.candidate == 0)
  }
}
