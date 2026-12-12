import Testing
import AppKit
import EmbyScopeCore
@testable import EmbyScopeApp

@MainActor
struct ShareArtworkTests {
  private let titles = ["潮汐之后", "失重时刻", "山海来信", "最后一班列车", "明日花园", "长夜微光", "远山回声", "第七封信", "海岸线", "小城漫游", "不应出现在图里的第十一部"]
  private func verify(_ data: Data?) throws {
    let png = try #require(data)
    #expect(png.prefix(8) == Data([137, 80, 78, 71, 13, 10, 26, 10]))
    let bitmap = try #require(NSBitmapImageRep(data: png))
    #expect(bitmap.pixelsWide == 1200)
    #expect(bitmap.pixelsHigh > 1200)
  }

  @Test func annualPNGIncludesTwelveMonthsAndTenFavorites() throws {
    let items = titles.prefix(10).enumerated().map { index, title in
      ["id": String(index), "title": title, "date": "2026-02-12", "rating": index <= 3 ? 5 : 4] as [String: Any]
    }
    let data: [String: Any] = [
      "year": "2026", "years": ["2026"], "timeZone": "Asia/Shanghai",
      "trakt": ["total": 124, "movies": 94, "series": 30, "unknown": 0, "months": [9, 12, 15, 7, 12, 3, 11, 12, 17, 22, 11, 9]],
      "douban": ["total": 86, "movies": 70, "series": 13, "unknown": 3, "months": [4, 1, 6, 7, 8, 0, 8, 6, 8, 15, 12, 11]],
      "ratings": [6, 2, 6, 24, 33, 15], "favorites": items, "ignoredTraktDates": 0, "ignoredDoubanDates": 0
    ]
    let report = try JSONDecoder().decode(AnnualReport.self, from: JSONSerialization.data(withJSONObject: data))
    try verify(ShareArtwork.annual(report).png())
  }

  @Test func collectionPNGRespectsRankingAndUsesArtworkForMissingPosters() throws {
    let items = titles.enumerated().map { index, title in
      ["id": String(index), "title": title, "type": index % 3 == 2 ? "Series" : "Movie", "comment": "个人短评"]
    }
    let data: [String: Any] = ["id": "test", "revision": 1, "title": "值得一看再看的十部佳作", "items": items]
    let list = try JSONDecoder().decode(DoubanCollection.self, from: JSONSerialization.data(withJSONObject: data))
    let artwork = ShareArtwork.collection(list)
    #expect(artwork.entries.map(\.title) == Array(titles.prefix(10)))
    let assets = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("assets")
    var covers: [String: CGImage] = [:]
    for (id, file) in [("0", "demo-cover.png"), ("1", "demo-space.png")] {
      let image = try #require(NSImage(contentsOf: assets.appendingPathComponent(file)))
      covers[id] = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
    }
    try verify(artwork.png(covers: covers))
  }
}
