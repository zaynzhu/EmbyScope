import Foundation

public struct WorkLink: Decodable {
  public let title: String
  public let type: String
  public let year: Int?
  public let providerIds: [String: String]
  public var identity: String {
    providerIds.sorted { $0.key < $1.key }.map { "\($0.key.uppercased()) \($0.value)" }.joined(separator: " · ")
  }
}

public struct WatchlistEntry: Decodable, Identifiable {
  public struct Work: Decodable {
    public struct Origin: Decodable {
      public let kind: String
      public let key: String?
      public let serverId: String?
      public let itemId: String?
    }
    public let title: String
    public let originalTitle: String
    public let type: String
    public let year: Int?
    public let link: WorkLink?
    public let origin: Origin
  }
  public let id: String
  public let work: Work
  public let note: String
  public let pinned: Bool
  public let createdAt: String
  public let sourceAvailable: Bool
  public let library: LibraryMatch
  public var sourceLabel: String { ["trakt": "Trakt", "library": "片库", "douban": "豆瓣", "manual": "手动添加"][work.origin.kind] ?? "未知来源" }
}
public struct WatchlistResponse: Decodable {
  public let items: [WatchlistEntry]
  public let total: Int
  public let page: Int
  public let pages: Int
}
public struct WatchlistAdded: Decodable {
  public let id: String
  public let created: Bool
}

public struct WatchlistPick: Decodable {
  public struct Choice: Decodable, Identifiable {
    public let id: String
    public let title: String
    public let type: String
    public let year: Int?
    public let minutes: Int?
    public let rating: Double?
    public let genres: [String]
    public let note: String
    public let origin: WatchlistEntry.Work.Origin
    public let sourceAvailable: Bool
    public let resource: Media?
    public var summary: String {
      let typeName = ["Movie": "电影", "Series": "剧集"][type] ?? "未分类"
      return [typeName, year.map(String.init), minutes.map { "\($0) 分钟" }, rating.map { String(format: "片库 %.1f 分", $0) }]
        .compactMap { $0 }.joined(separator: " · ")
    }
  }
  public let choice: Choice?
  public let count: Int
  public let total: Int
  public let genres: [String]
}
