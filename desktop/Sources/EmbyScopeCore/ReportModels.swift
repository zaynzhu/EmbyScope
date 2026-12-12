import Foundation

public struct AnnualReport: Decodable, Identifiable {
  public struct Totals: Decodable {
    public let total: Int
    public let movies: Int
    public let series: Int
    public let unknown: Int
    public let months: [Int]
    public var details: String {
      "电影 \(movies)   剧集 \(series)" + (unknown > 0 ? "   未分类 \(unknown)" : "")
    }
  }
  public struct Favorite: Decodable, Identifiable {
    public let id: String
    public let title: String
    public let date: String
    public let rating: Int
  }
  public struct Month: Identifiable {
    public let id: String
    public let number: Int
    public let trakt: Int
    public let douban: Int
  }
  public let year: String
  public var id: String { year }
  public let years: [String]
  public let timeZone: String
  public let trakt: Totals
  public let douban: Totals
  public let ratings: [Int]
  public let favorites: [Favorite]
  public let ignoredTraktDates: Int
  public let ignoredDoubanDates: Int
  public var isEmpty: Bool { trakt.total == 0 && douban.total == 0 }
  public var months: [Month] {
    zip(trakt.months, douban.months).enumerated().map { offset, values in
      Month(id: year + String(format: "-%02d", offset + 1), number: offset + 1, trakt: values.0, douban: values.1)
    }
  }
  public var peak: Int { max(1, trakt.months.max() ?? 0, douban.months.max() ?? 0) }
}

public struct AnniversaryList: Decodable {
  public struct Memory: Decodable, Identifiable {
    public let id: String
    public let source: String
    public let key: String
    public let date: String
    public let title: String
    public let type: String
    public let rating: Int?
    public let comment: String?
    public var subtitle: String {
      let category = ["Series": "剧集", "Movie": "电影"][type] ?? "未分类"
      if source == "trakt" { return "Trakt · \(category)" }
      return "豆瓣 · \(category) · " + (rating.map { "我的评分 \($0) / 5" } ?? "未评分")
    }
  }
  public let today: String
  public let timeZone: String
  public let total: Int
  public let items: [Memory]
  public let page: Int
  public let pages: Int
  public let ignoredTraktDates: Int
  public let ignoredDoubanDates: Int
}
