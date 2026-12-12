import Foundation

public struct ArrivalTarget: Decodable {
  public let item: Media?
  public let key: String?
}

public struct ArrivalList: Decodable {
  public struct Entry: Decodable, Identifiable {
    public struct Work: Decodable {
      public let title: String
      public let originalTitle: String?
    }
    public struct Destination: Decodable {
      public let kind: String
      public let key: String?
      public let season: Int?
      public let episode: Int?
    }
    public let id: String
    public let work: Work
    public let sources: [String]
    public let destination: Destination
    public let createdAt: String
    public let readAt: String?
    public var label: String {
      if let season = destination.season, let episode = destination.episode { return "下一集已收录 · 第 \(season) 季 第 \(episode) 集" }
      return "想看的电影已有资源"
    }
  }
  public let items: [Entry]
  public let total: Int
  public let unread: Int
  public let page: Int
  public let pages: Int
  public let error: String?
}
