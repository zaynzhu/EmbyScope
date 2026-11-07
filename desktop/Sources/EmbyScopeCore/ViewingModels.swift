import Foundation

public struct ViewingWork: Decodable, Identifiable {
  public let key: String
  public let kind: String
  public let mediaId: String
  public let type: String
  public let title: String
  public let originalTitle: String
  public let year: Int?
  public let providerIds: [String: String]
  public let identityConflict: Bool
  public let posterPath: String?
  public let overview: String?
  public let genres: [String]
  public let metadataAt: String?
  public let unavailable: Bool?
  public var id: String { key }
}

public struct LibraryMatch: Decodable {
  public struct Source: Decodable, Identifiable {
    public let item: Media
    public let cache: Dataset
    public var id: String { item.key }
  }
  public let state: String
  public let sources: [Source]
  public let complete: Bool
  public let message: String
}

public struct TraktDetail: Decodable {
  public let work: ViewingWork
  public let library: LibraryMatch
  public let collection: String
  public let records: [TraktItem]
  public let total: Int
  public let page: Int
  public let pages: Int
  public let counts: [String: Int]
  public let updatedAt: String?
  public let metadataError: String?
  public var tracking: TrackingState?
}

public struct TrackingState: Decodable {
  public let following: Bool
  public let automatic: Bool
  public let supported: Bool
}

public struct TrackingList: Decodable {
  public struct Entry: Decodable, Identifiable {
    public struct Target: Decodable {
      public let season: Int
      public let episode: Int
      public let mode: String
      public var label: String { "\(mode == "resume" ? "继续观看" : "下一集") · 第 \(season) 季 第 \(episode) 集" }
    }
    public struct Source: Decodable, Identifiable {
      public let item: Media
      public let updatedAt: String?
      public let reasons: [String]
      public let running: Bool
      public let state: String
      public var id: String { item.key }
    }
    public let work: ViewingWork
    public let watched: TraktItem?
    public let playback: TraktItem?
    public let target: Target?
    public let sources: [Source]
    public let state: String
    public let message: String
    public let updatedAt: String?
    public var id: String { work.key }
    public var stateLabel: String { ["available": "已有收录", "notFound": "缓存未收录", "unknown": "待确认"][state] ?? "待确认" }
  }
  public let items: [Entry]
  public let total: Int
  public let page: Int
  public let pages: Int
  public let connected: Bool
  public let running: Bool
}
