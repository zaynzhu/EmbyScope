import Foundation

public struct SearchPage<T: Decodable>: Decodable {
  public let items: [T]
  public let total: Int
  public let page: Int
  public let pages: Int
}
public struct UnifiedSearchResult: Decodable {
  public let query: String
  public let library: SearchPage<Media>
  public let trakt: SearchPage<ViewingWork>
  public let douban: SearchPage<DoubanItem>
  public let libraryComplete: Bool
  public let totalServers: Int
  public let knownServers: Int
}
